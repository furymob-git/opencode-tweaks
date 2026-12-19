import type { Context } from "@opencode/plugin/tui/context"
import { describe, expect, it, vi } from "vitest"
import { emptyProgressStats } from "../progress/stats"
import { progressTweak } from "./progress"
import { startProgress } from "./progress-sync"
import type { SettingsStore } from "./settings"
import type { SettingValue } from "./types"

function harness(
  options: { sessionDirectory?: string | null; sessions?: Record<string, string | null> } = {},
) {
  const settings: Record<string, SettingValue> = Object.fromEntries(
    progressTweak.settings.map((setting) => [setting.id, setting.default]),
  )
  settings.enabled = true
  settings.estimate = true
  settings.mode = "command"

  const store: SettingsStore = {
    read: (_tweak, setting) => ({
      value: settings[setting.id] ?? setting.default,
      source: "user",
    }),
    set: async () => {},
    reset: async () => {},
  }
  const calls: unknown[] = []
  const locations: unknown[] = []
  const handlers = new Map<string, (event: unknown) => void>()
  const armed = { sessions: {} as Record<string, boolean> }
  const stats = emptyProgressStats()
  const toast = { show: vi.fn() }
  const sessionDirectory =
    options.sessionDirectory === undefined ? "C:/repo/.opencode/portable" : options.sessionDirectory
  const sessions = options.sessions ?? { ses_one: sessionDirectory }
  const route: { sessionID: string | undefined } = { sessionID: "ses_one" }

  const context = {
    location: { directory: "C:/repo" },
    ui: {
      router: {
        current: () =>
          route.sessionID ? { type: "session", sessionID: route.sessionID } : { type: "home" },
      },
      toast,
    },
    data: {
      session: {
        get: (id: string) => {
          const directory = sessions[id]
          return directory ? { location: { directory } } : undefined
        },
        status: () => "running",
      },
      on: (type: string, handler: (event: unknown) => void) => {
        handlers.set(type, handler)
        return () => handlers.delete(type)
      },
    },
    client: {
      rpc: () => ({
        configure: async (input: unknown, rpcOptions?: unknown) => {
          calls.push(input)
          locations.push(rpcOptions)
          return { ok: true }
        },
      }),
    },
    storage: {
      memory: () => [armed, (mutation: (draft: typeof armed) => void) => mutation(armed)],
      store: () => [
        stats,
        async (mutation: (draft: typeof stats) => void) => {
          mutation(stats)
        },
      ],
    },
  } as unknown as Context

  return { context, store, calls, locations, settings, handlers, toast, route, sessions }
}

describe("startProgress estimate gate", () => {
  it("only asks on an armed command turn or in auto mode", async () => {
    const test = harness()
    const controller = startProgress(test.context, test.store)

    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: false,
      sessionID: "ses_one",
      updates: "replies",
    })

    controller.toggle()
    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: true,
      sessionID: "ses_one",
      updates: "replies",
    })
    expect(test.toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Progress on for this turn." }),
    )

    controller.toggle()
    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: false,
      sessionID: "ses_one",
      updates: "replies",
    })

    test.settings.mode = "auto"
    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: true,
      sessionID: "ses_one",
      updates: "replies",
    })

    controller.dispose()
  })

  it("turns the instruction off with the estimate setting", async () => {
    const test = harness()
    const controller = startProgress(test.context, test.store)

    controller.toggle()
    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: true,
      sessionID: "ses_one",
      updates: "replies",
    })

    test.settings.estimate = false
    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: false,
      sessionID: "ses_one",
      updates: "replies",
    })

    controller.dispose()
  })

  it("forwards the selected update mode", async () => {
    const test = harness()
    const controller = startProgress(test.context, test.store)

    test.settings.updates = "tools"
    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: false,
      sessionID: "ses_one",
      updates: "tools",
    })

    controller.toggle()
    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: true,
      sessionID: "ses_one",
      updates: "tools",
    })

    controller.dispose()
  })

  it("targets the plugin instance for the session directory", async () => {
    const test = harness()
    const controller = startProgress(test.context, test.store)

    controller.toggle()
    await controller.configure()

    expect(test.locations.at(-1)).toEqual({
      location: { directory: "C:/repo/.opencode/portable" },
    })

    controller.dispose()
  })

  it("falls back to the workspace when the session is not loaded", async () => {
    const test = harness({ sessionDirectory: null })
    const controller = startProgress(test.context, test.store)

    controller.toggle()
    await controller.configure()

    expect(test.locations.at(-1)).toEqual({ location: { directory: "C:/repo" } })

    controller.dispose()
  })

  it("keeps an armed background session when another tab is on screen", async () => {
    const test = harness({
      sessions: { ses_one: "C:/repo/one", ses_two: "C:/repo/two" },
    })
    const controller = startProgress(test.context, test.store)

    test.route.sessionID = "ses_one"
    controller.toggle()
    await controller.configure()

    test.route.sessionID = "ses_two"
    await controller.configure()

    expect(test.calls.slice(-2)).toEqual([
      { estimate: true, sessionID: "ses_one", updates: "replies" },
      { estimate: false, sessionID: "ses_two", updates: "replies" },
    ])
    expect(test.locations.slice(-2)).toEqual([
      { location: { directory: "C:/repo/one" } },
      { location: { directory: "C:/repo/two" } },
    ])
    expect(controller.armed("ses_one")).toBe(true)

    controller.dispose()
  })

  it("removes only the session that was disarmed", async () => {
    const test = harness({
      sessions: { ses_one: "C:/repo/one", ses_two: "C:/repo/two" },
    })
    const controller = startProgress(test.context, test.store)

    test.route.sessionID = "ses_one"
    controller.toggle()
    test.route.sessionID = "ses_two"
    controller.toggle()
    await controller.configure()
    expect(controller.armed("ses_one")).toBe(true)
    expect(controller.armed("ses_two")).toBe(true)

    controller.toggle()
    await controller.configure()

    expect(test.calls.slice(-2)).toEqual([
      { estimate: true, sessionID: "ses_one", updates: "replies" },
      { estimate: false, sessionID: "ses_two", updates: "replies" },
    ])
    expect(controller.armed("ses_one")).toBe(true)
    expect(controller.armed("ses_two")).toBe(false)

    controller.dispose()
  })
})

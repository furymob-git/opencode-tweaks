import type { Context } from "@opencode/plugin/tui/context"
import { describe, expect, it, vi } from "vitest"
import { emptyProgressStats } from "../progress/stats"
import { progressTweak } from "./progress"
import { startProgress } from "./progress-sync"
import type { SettingsStore } from "./settings"
import type { SettingValue } from "./types"

function harness(options: { sessionDirectory?: string | null } = {}) {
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

  const context = {
    location: { directory: "C:/repo" },
    ui: {
      router: { current: () => ({ type: "session", sessionID: "ses_one" }) },
      toast,
    },
    data: {
      session: {
        get: () =>
          sessionDirectory === null ? undefined : { location: { directory: sessionDirectory } },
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

  return { context, store, calls, locations, settings, handlers, toast }
}

describe("startProgress estimate gate", () => {
  it("only asks on an armed command turn or in auto mode", async () => {
    const test = harness()
    const controller = startProgress(test.context, test.store)

    await controller.configure()
    expect(test.calls.at(-1)).toEqual({
      estimate: false,
      sessionID: undefined,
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
      sessionID: undefined,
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
      sessionID: undefined,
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
      sessionID: undefined,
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
})

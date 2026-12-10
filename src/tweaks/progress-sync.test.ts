import type { Context } from "@opencode/plugin/tui/context"
import { describe, expect, it, vi } from "vitest"
import { emptyProgressStats } from "../progress/stats"
import { progressTweak } from "./progress"
import { startProgress } from "./progress-sync"
import type { SettingsStore } from "./settings"
import type { SettingValue } from "./types"

function harness() {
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
  const handlers = new Map<string, (event: unknown) => void>()
  const armed = { sessions: {} as Record<string, boolean> }
  const stats = emptyProgressStats()
  const toast = { show: vi.fn() }

  const context = {
    location: { directory: "C:/repo" },
    ui: {
      router: { current: () => ({ type: "session", sessionID: "ses_one" }) },
      toast,
    },
    data: {
      session: { status: () => "running" },
      on: (type: string, handler: (event: unknown) => void) => {
        handlers.set(type, handler)
        return () => handlers.delete(type)
      },
    },
    client: {
      rpc: () => ({
        configure: async (input: unknown) => {
          calls.push(input)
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

  return { context, store, calls, settings, handlers, toast }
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
})

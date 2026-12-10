import { describe, expect, it } from "vitest"
import plugin from "./index"
import { PROGRESS_INSTRUCTION, PROGRESS_TOOL_INSTRUCTION } from "./progress/feedback"
import { Portable, Progress, Quota } from "./rpc"

type PluginContext = Parameters<typeof plugin.setup>[0]

type HookCallback = (request: {
  sessionID: string
  system: Array<{ type: "text"; text: string }>
}) => void | Promise<void>

function harness() {
  let configure: ((input: unknown) => Promise<unknown>) | undefined
  let contextHook: HookCallback | undefined
  const disposals: string[] = []

  const context = {
    location: { directory: "C:/repo" },
    rpc: {
      register: async (definition: { id: string }, methods: Record<string, unknown>) => {
        if (definition.id === Progress.id) {
          configure = methods.configure as (input: unknown) => Promise<unknown>
        }
        return {
          dispose: async () => {
            disposals.push(definition.id)
          },
        }
      },
    },
    session: {
      hook: async (name: string, callback: HookCallback) => {
        if (name === "context") contextHook = callback
        return {
          dispose: async () => {
            disposals.push(`hook:${name}`)
          },
        }
      },
    },
  } as unknown as PluginContext

  return {
    context,
    disposals,
    configure: () => configure,
    hook: () => contextHook,
  }
}

describe("server setup", () => {
  it("appends the estimate instruction only while the gate is on", async () => {
    const test = harness()
    const cleanup = await plugin.setup(test.context)
    const configure = test.configure()
    const hook = test.hook()

    expect(configure).toBeTypeOf("function")
    expect(hook).toBeTypeOf("function")

    const request = { sessionID: "ses_one", system: [{ type: "text" as const, text: "base" }] }
    await hook?.(request)
    expect(request.system.map((part) => part.text)).toEqual(["base"])

    await configure?.({ estimate: true, sessionID: "ses_one" })
    await hook?.(request)
    await hook?.(request)
    expect(request.system.map((part) => part.text)).toEqual(["base", PROGRESS_INSTRUCTION])

    const other = { sessionID: "ses_two", system: [{ type: "text" as const, text: "base" }] }
    await hook?.(other)
    expect(other.system.map((part) => part.text)).toEqual(["base"])

    await configure?.({ estimate: false })
    const off = { sessionID: "ses_one", system: [{ type: "text" as const, text: "base" }] }
    await hook?.(off)
    expect(off.system.map((part) => part.text)).toEqual(["base"])

    await cleanup?.()
    expect(test.disposals).toEqual(["hook:context", Progress.id, Portable.id, Quota.id])
  })

  it("forwards the selected update mode", async () => {
    const test = harness()
    const cleanup = await plugin.setup(test.context)

    await test.configure()?.({ estimate: true, sessionID: "ses_one", updates: "tools" })
    const request = { sessionID: "ses_one", system: [{ type: "text" as const, text: "base" }] }
    await test.hook()?.(request)

    expect(request.system.map((part) => part.text)).toEqual(["base", PROGRESS_TOOL_INSTRUCTION])
    await cleanup?.()
  })

  it("stays inert when a build has no session hooks", async () => {
    const test = harness()
    const context = { ...test.context, session: undefined } as unknown as PluginContext

    const cleanup = await plugin.setup(context)
    expect(test.configure()).toBeTypeOf("function")
    expect(test.hook()).toBeUndefined()
    await expect(cleanup?.()).resolves.toBeUndefined()
  })
})

describe("progress rpc", () => {
  it("returns an acknowledgement", async () => {
    const test = harness()
    const cleanup = await plugin.setup(test.context)
    const result = await test.configure()?.({ estimate: true, sessionID: "ses_one" })
    expect(result).toEqual({ ok: true })
    await cleanup?.()
  })
})

import { describe, expect, it } from "vitest"
import plugin from "./index"
import {
  PROGRESS_INSTRUCTION,
  PROGRESS_TOOL_INSTRUCTION,
  PROGRESS_TOOL_REMINDER,
} from "./progress/feedback"
import { Auto, Portable, Progress, Quota } from "./rpc"

type PluginContext = Parameters<typeof plugin.setup>[0]

type HookRequest = {
  sessionID: string
  system: Array<{ type: "text"; text: string }>
  messages?: Array<{ role: string; content: Array<{ type: string; text?: string }> }>
}

type HookCallback = (request: HookRequest) => void | Promise<void>

interface TestAgent {
  id: string
  name: string
  mode: "primary" | "subagent" | "all"
  hidden: boolean
  permissions: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>
  [key: string]: unknown
}

const freeModel = {
  providerID: "free-provider",
  id: "free-big",
  name: "Free Big",
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
  limit: { context: 200_000, output: 8_000 },
  variants: [],
  time: { released: 10 },
}

function harness() {
  let configure: ((input: unknown) => Promise<unknown>) | undefined
  let autoConfigure: ((input: unknown) => Promise<unknown>) | undefined
  let autoStatus: ((input: unknown) => Promise<unknown>) | undefined
  let autoTrace: ((input: unknown) => Promise<unknown>) | undefined
  const storageData = new Map<string, unknown>()
  let contextHook: HookCallback | undefined
  const disposals: string[] = []

  const agents = new Map<string, TestAgent>(
    (
      [
        { id: "build", name: "Build", mode: "primary" },
        { id: "general", name: "General", mode: "subagent" },
      ] satisfies Array<Pick<TestAgent, "id" | "name" | "mode">>
    ).map((agent) => [
      agent.id,
      { ...agent, hidden: false, permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    ]),
  )

  const editor = {
    list: () => [...agents.values()],
    get: (id: string) => agents.get(id),
    update: (id: string, update: (agent: TestAgent) => void) => {
      const agent =
        agents.get(id) ??
        ({ id, name: id, mode: "all", hidden: false, permissions: [] } satisfies TestAgent)
      agents.set(id, agent)
      update(agent)
    },
    remove: (id: string) => {
      agents.delete(id)
    },
  }

  const context = {
    location: { directory: "C:/repo" },
    rpc: {
      register: async (definition: { id: string }, methods: Record<string, unknown>) => {
        if (definition.id === Progress.id) {
          configure = methods.configure as (input: unknown) => Promise<unknown>
        }
        if (definition.id === Auto.id) {
          autoConfigure = methods.configure as (input: unknown) => Promise<unknown>
          autoStatus = methods.status as (input: unknown) => Promise<unknown>
          autoTrace = methods.trace as (input: unknown) => Promise<unknown>
        }
        return {
          dispose: async () => {
            disposals.push(definition.id)
          },
        }
      },
    },
    agent: {
      transform: async (callback: (input: typeof editor) => void) => {
        callback(editor)
        return {
          dispose: async () => {
            disposals.push("agent:transform")
          },
        }
      },
    },
    model: {
      list: async () => ({ location: { directory: "C:/repo" }, data: [freeModel] }),
    },
    event: {
      subscribe: () => (async function* () {})(),
    },
    storage: {
      get: async (key: string) => storageData.get(key),
      set: async (key: string, value: unknown) => {
        storageData.set(key, value)
      },
      remove: async (key: string) => {
        storageData.delete(key)
      },
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...storageData.keys()]
          .filter((key) => key.startsWith(prefix))
          .sort()
          .map((key) => ({ key, value: storageData.get(key) })),
      }),
    },
    tool: {
      hook: async (name: string) => ({
        dispose: async () => {
          disposals.push(`hook:${name}`)
        },
      }),
    },
    session: {
      list: async () => [],
      get: async () => undefined,
      update: async () => {},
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
    agents,
    configure: () => configure,
    autoConfigure: () => autoConfigure,
    autoStatus: () => autoStatus,
    autoTrace: () => autoTrace,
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
    expect(test.disposals).toEqual([
      "hook:context",
      Progress.id,
      Portable.id,
      Auto.id,
      "hook:experimental.idle",
      "hook:execute.after",
      "agent:transform",
      Quota.id,
    ])
  })

  it("repeats the tool rule in the current user message", async () => {
    const test = harness()
    const cleanup = await plugin.setup(test.context)

    await test.configure()?.({ estimate: true, sessionID: "ses_one", updates: "tools" })
    const request = {
      sessionID: "ses_one",
      system: [{ type: "text" as const, text: "base" }],
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    }
    await test.hook()?.(request)
    await test.hook()?.(request)

    expect(request.system.map((part) => part.text)).toEqual(["base", PROGRESS_TOOL_INSTRUCTION])
    expect(request.messages?.[0]?.content).toEqual([
      { type: "text", text: "hello" },
      { type: "text", text: PROGRESS_TOOL_REMINDER },
    ])
    await cleanup?.()
  })

  it("keeps the user message clean in replies mode", async () => {
    const test = harness()
    const cleanup = await plugin.setup(test.context)

    await test.configure()?.({ estimate: true, sessionID: "ses_one" })
    const request = {
      sessionID: "ses_one",
      system: [{ type: "text" as const, text: "base" }],
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    }
    await test.hook()?.(request)

    expect(request.system.map((part) => part.text)).toEqual(["base", PROGRESS_INSTRUCTION])
    expect(request.messages?.[0]?.content).toEqual([{ type: "text", text: "hello" }])
    await cleanup?.()
  })

  it("registers the Auto team on configure and reports it", async () => {
    const test = harness()
    const cleanup = await plugin.setup(test.context)

    await test.autoConfigure()?.({ enabled: true, profile: "free" })

    expect(test.agents.get("auto")?.mode).toBe("primary")
    expect(test.agents.get("auto-worker")?.mode).toBe("subagent")
    expect(test.agents.get("auto-worker")?.model).toEqual({
      providerID: "free-provider",
      id: "free-big",
    })

    const status = (await test.autoStatus()?.({})) as {
      enabled: boolean
      profile: string
      agents: Array<{ role: string; model: string }>
    }
    expect(status).toMatchObject({ enabled: true, profile: "free" })
    expect(status.agents).toContainEqual({
      role: "auto-worker",
      model: "free-provider/free-big",
    })

    await test.autoConfigure()?.({ enabled: false })
    expect(test.agents.has("auto")).toBe(false)

    await cleanup?.()
  })

  it("records a trace and serves it over RPC", async () => {
    const test = harness()
    const cleanup = await plugin.setup(test.context)

    await test.autoConfigure()?.({ enabled: true, profile: "free" })
    const trace = (await test.autoTrace()?.({})) as { turn: string; content: string }

    expect(trace.turn).toBe("auto")
    expect(trace.content).toContain("auto.configure")
    expect(trace.content).toContain('"auto.profile":"free"')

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

import { describe, expect, it } from "vitest"
import { modelPool } from "./models"
import { defaultPolicy } from "./policy"
import {
  AUTO_AGENTS,
  type AutoAgent,
  type AutoAgentContext,
  type AutoAgentEditor,
  applyTeam,
  resolveTeam,
  startAutoAgents,
} from "./roles"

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

const paidModel = {
  providerID: "paid-provider",
  id: "paid-fast",
  name: "Paid Fast",
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 0.2 } }],
  limit: { context: 32_000, output: 4_000 },
  variants: [{ id: "high" }],
  time: { released: 20 },
}

function baseAgent(overrides: Partial<AutoAgent> & Pick<AutoAgent, "id">): AutoAgent {
  return {
    name: overrides.id,
    mode: "primary",
    hidden: false,
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    ...overrides,
  }
}

function fakeEditor(initial: readonly AutoAgent[]) {
  const agents = new Map(initial.map((agent) => [agent.id, { ...agent }]))

  const editor: AutoAgentEditor = {
    list: () => [...agents.values()],
    get: (id) => agents.get(id),
    update: (id, update) => {
      const agent =
        agents.get(id) ??
        ({
          id,
          name: id,
          mode: "all",
          hidden: false,
          permissions: [],
        } satisfies AutoAgent)
      agents.set(id, agent)
      update(agent)
    },
    remove: (id) => {
      agents.delete(id)
    },
  }

  return { editor, agents }
}

describe("auto team", () => {
  const models = modelPool([freeModel, paidModel])

  it("resolves one model per role under the profile", () => {
    const team = resolveTeam(models, { ...defaultPolicy(), profile: "free" })

    expect([...team.keys()]).toEqual(AUTO_AGENTS.map((agent) => agent.id))
    for (const model of team.values()) expect(model?.providerID).toBe("free-provider")
  })

  it("registers the conductor and hidden roles with models and permissions", () => {
    const { editor, agents } = fakeEditor([
      baseAgent({ id: "build", name: "Build" }),
      baseAgent({ id: "general", name: "General", mode: "subagent" }),
    ])
    const team = resolveTeam(models, { ...defaultPolicy(), profile: "free" })

    applyTeam(editor, team, true)

    expect([...agents.keys()].sort()).toEqual(
      [...AUTO_AGENTS.map((entry) => entry.id), "build", "general"].sort(),
    )

    const conductor = agents.get("auto")
    expect(conductor?.mode).toBe("primary")
    expect(conductor?.hidden).toBe(false)
    expect(conductor?.system).toMatch(/conductor/)
    // Adaptive: the conductor may do a small task itself, but cannot spawn
    // arbitrary subagents outside the routed team.
    expect(conductor?.permissions).not.toContainEqual({
      action: "edit",
      resource: "*",
      effect: "deny",
    })
    expect(conductor?.permissions).toContainEqual({
      action: "subagent",
      resource: "*",
      effect: "deny",
    })

    const scout = agents.get("auto-scout")
    expect(scout?.mode).toBe("subagent")
    // Subagent-only agents stay out of the primary picker without being hidden,
    // and a hidden agent is not offered by the subagent tool.
    expect(scout?.hidden).toBe(false)
    expect(scout?.model).toEqual({ providerID: "free-provider", id: "free-big" })
    expect(scout?.permissions).toContainEqual({
      action: "read",
      resource: "*.env*",
      effect: "deny",
    })

    // The template is never modified by cloning.
    expect(agents.get("build")?.system).toBeUndefined()
  })

  it("removes the team when Auto is off", () => {
    const { editor, agents } = fakeEditor([
      baseAgent({ id: "build" }),
      baseAgent({ id: "general", mode: "subagent" }),
    ])
    const team = resolveTeam(models, defaultPolicy())

    applyTeam(editor, team, true)
    applyTeam(editor, team, false)

    expect([...agents.keys()]).toEqual(["build", "general"])
  })
})

describe("auto agent registration", () => {
  it("applies a policy and exposes the team", async () => {
    const { editor } = fakeEditor([
      baseAgent({ id: "build" }),
      baseAgent({ id: "general", mode: "subagent" }),
    ])
    const transforms: Array<(input: AutoAgentEditor) => void> = []

    const context: AutoAgentContext = {
      agent: {
        transform: async (callback) => {
          transforms.push(callback)
          callback(editor)
          return { dispose: async () => {} }
        },
      },
      model: { list: async () => ({ data: [freeModel, paidModel] }) },
    }

    const registration = startAutoAgents(context)
    // The baseline runs at once so every instance knows the roles.
    expect(transforms).toHaveLength(1)
    expect(editor.get("auto-worker")?.hidden).toBe(true)
    expect(editor.get("auto")).toBeUndefined()

    await registration.apply({ ...defaultPolicy(), enabled: true, profile: "free" })

    expect(transforms).toHaveLength(2)
    expect(editor.get("auto-worker")?.hidden).toBe(false)
    expect(registration.team().get("auto-worker")?.id).toBe("free-big")
    expect(editor.get("auto")?.model).toEqual({ providerID: "free-provider", id: "free-big" })

    // Manual keeps the user's own /model choice for the conductor only.
    await registration.apply({
      ...defaultPolicy(),
      enabled: true,
      profile: "free",
      conductorModel: "manual",
    })
    expect(editor.get("auto")?.model).toBeUndefined()
    expect(editor.get("auto-worker")?.model).toEqual({
      providerID: "free-provider",
      id: "free-big",
    })

    await registration.apply({ ...defaultPolicy(), enabled: false })
    expect(transforms).toHaveLength(4)
    expect(editor.get("auto")).toBeUndefined()

    await registration.dispose()
  })
})

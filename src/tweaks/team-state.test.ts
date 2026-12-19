import { describe, expect, it } from "vitest"
import {
  isAutoActive,
  peekLines,
  roleOf,
  shortModel,
  teamCounts,
  teamFamily,
  teamRoster,
  teamRows,
  teamSummary,
  toTeamSession,
} from "./team-state"

const now = 1_800_000_000_000

const sessions = [
  { id: "root", agent: "auto", time: { created: now - 120_000, busy: now - 110_000 } },
  { id: "child", parentID: "root", agent: "auto-worker", time: { created: now - 60_000 } },
  { id: "grand", parentID: "child", agent: "auto-reviewer", time: { created: now - 30_000 } },
  { id: "other", agent: "build", time: { created: now - 500_000 } },
]

const statuses: Record<string, "idle" | "running"> = {
  root: "running",
  child: "running",
  grand: "idle",
  other: "running",
}

const statusOf = (id: string) => statuses[id] ?? "idle"

describe("team family", () => {
  it("reads a session and rejects entries without an ID", () => {
    expect(toTeamSession(sessions[1])).toMatchObject({
      id: "child",
      parentID: "root",
      agent: "auto-worker",
    })
    expect(toTeamSession({ time: { created: 1 } })).toBeUndefined()
  })

  it("collects only the root's descendants, with depth", () => {
    const parsed = sessions.map(toTeamSession).filter((session) => session !== undefined)
    const nodes = teamFamily(parsed, "root", statusOf)

    expect(nodes.map((node) => [node.id, node.depth, node.status])).toEqual([
      ["root", 0, "running"],
      ["child", 1, "running"],
      ["grand", 2, "idle"],
    ])
  })

  it("returns nothing for an unknown root", () => {
    expect(teamFamily([], "root", statusOf)).toEqual([])
  })
})

describe("team rows and counts", () => {
  const parsed = sessions.map(toTeamSession).filter((session) => session !== undefined)
  const nodes = teamFamily(parsed, "root", statusOf)

  it("drops the root and puts running subagents first", () => {
    expect(teamRows(nodes).map((row) => row.id)).toEqual(["child", "grand"])
  })

  it("counts running and idle subagents", () => {
    expect(teamCounts(nodes)).toEqual({ running: 1, idle: 1, total: 2 })
  })

  it("summarizes the turn with elapsed time and cost", () => {
    const summary = teamSummary(nodes, now)
    expect(summary.running).toBe(1)
    expect(summary.total).toBe(2)
    expect(summary.cost).toBe(0)
    expect(summary.elapsed).toBe("1m 50s")
  })
})

describe("team labels", () => {
  it("turns agent IDs into short roles", () => {
    expect(roleOf("auto")).toBe("conductor")
    expect(roleOf("auto-worker")).toBe("worker")
    expect(roleOf("general")).toBe("general")
    expect(roleOf(undefined)).toBe("agent")
  })

  it("shortens a model reference", () => {
    expect(shortModel({ providerID: "p", id: "deepseek-v4.1-flash", variant: "max" })).toBe(
      "deepseek-v4.1-flash#max",
    )
    expect(shortModel({ providerID: "p", id: "a-very-long-model-name-here" }, 10)).toBe(
      "a-very-lo…",
    )
    expect(shortModel(undefined)).toBe("-")
  })
})

describe("team roster", () => {
  it("lists the Auto roles in team order with their models", () => {
    const roster = teamRoster([
      { id: "auto-worker", model: { providerID: "p", id: "big" } },
      { id: "auto", model: { providerID: "p", id: "conductor" } },
      { id: "auto-scout" },
      { id: "build" },
    ])

    expect(roster.map((role) => [role.id, role.role])).toEqual([
      ["auto-scout", "scout"],
      ["auto-worker", "worker"],
    ])
    expect(roster[1]?.model).toEqual({ providerID: "p", id: "big" })
  })

  it("knows whether the composer sits on Auto before a message", () => {
    const agents = [{ id: "auto", model: { providerID: "p", id: "m" } }]
    const live = { providerID: "p", modelID: "m" }

    expect(isAutoActive({ live, agents })).toBe(true)
    expect(isAutoActive({ live: { providerID: "p", modelID: "x" }, agents })).toBe(false)
    expect(isAutoActive({ agents })).toBe(false)
    expect(isAutoActive({ sessionAgent: "auto" })).toBe(true)
    // Build using the model Auto routed is still Build.
    expect(isAutoActive({ sessionAgent: "build", live, agents })).toBe(false)
  })
})

describe("conversation preview", () => {
  it("keeps the last lines, flattens text and reports tool state", () => {
    const messages = [
      {
        type: "user",
        content: [{ type: "text", text: "Fix the auth\nclient please" }],
      },
      {
        type: "assistant",
        content: [
          { type: "text", text: "Reading the file" },
          { type: "tool", name: "read", state: { status: "completed" } },
        ],
      },
      {
        type: "assistant",
        content: [{ type: "text", text: "Done, the refresh is fixed" }],
      },
    ]

    expect(peekLines(messages, 3)).toEqual([
      { kind: "text", label: "Reading the file" },
      { kind: "tool", label: "read", status: "completed" },
      { kind: "text", label: "Done, the refresh is fixed" },
    ])

    expect(peekLines(messages, 1)).toEqual([{ kind: "text", label: "Done, the refresh is fixed" }])
  })

  it("ignores empty text and malformed content", () => {
    expect(
      peekLines([
        { type: "assistant", content: [{ type: "text", text: "   " }] },
        { type: "assistant" },
        null,
      ]),
    ).toEqual([])
  })
})

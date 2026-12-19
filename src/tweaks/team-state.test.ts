import { describe, expect, it } from "vitest"
import {
  cleanModelName,
  compactModelName,
  displayNames,
  isAutoActive,
  peekLines,
  roleOf,
  SPINNER,
  shortModel,
  shortTitle,
  spinnerFrame,
  type TeamNode,
  teamCounts,
  teamFamily,
  teamGroups,
  teamLines,
  teamRoster,
  teamRows,
  teamSummary,
  titleRole,
  toTeamSession,
  variantOf,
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

describe("team groups", () => {
  function node(overrides: Partial<TeamNode> & Pick<TeamNode, "id" | "agent">): TeamNode {
    return {
      depth: 1,
      status: "idle",
      created: 0,
      cost: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      ...overrides,
    }
  }

  it("collapses rows of one agent and counts the running ones", () => {
    const groups = teamGroups([
      node({
        id: "a",
        agent: "auto-worker",
        status: "running",
        model: { providerID: "p", id: "m" },
      }),
      node({ id: "b", agent: "auto-worker", model: { providerID: "p", id: "m" } }),
      node({ id: "c", agent: "auto-reviewer", model: { providerID: "q", id: "n" } }),
    ])

    expect(groups.map((group) => [group.role, group.rows.length, group.running])).toEqual([
      ["worker", 2, 1],
      ["reviewer", 1, 0],
    ])
    expect(groups.map((group) => group.rows.map((row) => row.id))).toEqual([["a", "b"], ["c"]])
    expect(groups[0]?.model).toEqual({ providerID: "p", id: "m" })
  })

  it("lists every roster role once and appends a group missing from it", () => {
    const roster = [
      { id: "auto-scout", role: "scout", model: { providerID: "p", id: "m" } },
      { id: "auto-worker", role: "worker" },
    ]
    const groups = teamGroups([
      node({ id: "a", agent: "auto-worker" }),
      node({ id: "b", agent: "auto-reviewer" }),
    ])
    const lines = teamLines(roster, groups)

    expect(lines.map((line) => [line.id, line.group?.rows.length ?? 0])).toEqual([
      ["auto-scout", 0],
      ["auto-worker", 1],
      ["auto-reviewer", 1],
    ])
    expect(lines[0]?.model).toEqual({ providerID: "p", id: "m" })
  })

  it("does not share a model when the variants differ", () => {
    const groups = teamGroups([
      node({ id: "a", agent: "auto-worker", model: { providerID: "p", id: "m", variant: "high" } }),
      node({ id: "b", agent: "auto-worker", model: { providerID: "p", id: "m", variant: "low" } }),
    ])

    expect(groups[0]?.model).toBeUndefined()
  })

  it("capitalizes a role name", () => {
    expect(titleRole("worker")).toBe("Worker")
    expect(titleRole("integrator")).toBe("Integrator")
    expect(titleRole("")).toBe("")
  })

  it("compacts a model name and hides the default variant", () => {
    expect(compactModelName("SubQ Savant 1.4 Free", 14)).toBe("SubQ Savant 1…")
    expect(compactModelName("Short", 14)).toBe("Short")
    expect(compactModelName("  Spaced   name ", 20)).toBe("Spaced name")
    expect(variantOf({ variant: "default" })).toBeUndefined()
    expect(variantOf({ variant: " max " })).toBe("max")
    expect(variantOf(undefined)).toBeUndefined()
  })

  it("cleans release and access noise from a model name", () => {
    expect(cleanModelName("SubQ Savant 1.4 Free")).toBe("SubQ Savant 1.4")
    expect(cleanModelName("Gemini 4 Carbon (High)")).toBe("Gemini 4 Carbon")
    expect(cleanModelName("DeepSeek V4.1 Flash Preview")).toBe("DeepSeek V4.1 Flash")
    expect(cleanModelName("Free")).toBe("Free")
  })

  it("keeps full names when cleaning would collide", () => {
    const names = new Map([
      ["p/a", "DeepSeek V4.1 Flash Free"],
      ["p/b", "DeepSeek V4.1 Flash Preview"],
      ["p/c", "SubQ Savant 1.4 Free"],
    ])
    const shown = displayNames(
      [
        { providerID: "p", id: "a" },
        { providerID: "p", id: "b" },
        { providerID: "p", id: "c" },
      ],
      names,
    )

    expect(shown.get("p/a")).toBe("DeepSeek V4.1 Flash Free")
    expect(shown.get("p/b")).toBe("DeepSeek V4.1 Flash Preview")
    expect(shown.get("p/c")).toBe("SubQ Savant 1.4")
  })

  it("shortens a task title without its role prefix", () => {
    expect(shortTitle("worker: Fix the sidebar gap", 12)).toBe("Fix the sid…")
    expect(shortTitle("worker:", 12)).toBeUndefined()
    expect(shortTitle(undefined, 12)).toBeUndefined()
    expect(shortTitle("worker: Tiny", 12)).toBe("Tiny")
  })

  it("animates through every spinner frame and wraps both ways", () => {
    expect(spinnerFrame(0)).toBe(SPINNER[0])
    expect(spinnerFrame(SPINNER.length)).toBe(SPINNER[0])
    expect(spinnerFrame(-1)).toBe(SPINNER.at(-1))
    expect(new Set(SPINNER.map((_, index) => spinnerFrame(index))).size).toBe(SPINNER.length)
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

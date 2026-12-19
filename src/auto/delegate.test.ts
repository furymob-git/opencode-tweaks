import { describe, expect, it } from "vitest"
import {
  briefText,
  type DelegateOptions,
  type DelegateSessionContext,
  delegateTask,
  lastReport,
  parseDelegateInput,
  plannedCandidates,
  reviewFindings,
  sessionDepth,
} from "./delegate"

const options: DelegateOptions = {
  agentFor: (role) => `auto-${role}`,
  modelFor: () => ({ providerID: "free-provider", id: "free-big" }),
  // The fake workspace has a git checkout, so worktree tests stay meaningful.
  gitWorkspace: () => true,
}

function harness(input: {
  agent?: string
  parentID?: string
  messages?: unknown[] | ((sessionID: string) => unknown[])
  wait?: (sessionID: string, index: number) => Promise<unknown>
}) {
  const sessions = new Map<string, Record<string, unknown>>([
    [
      "caller",
      {
        id: "caller",
        agent: input.agent ?? "auto",
        projectID: "proj",
        ...(input.parentID ? { parentID: input.parentID } : {}),
        location: { directory: "C:/repo" },
      },
    ],
  ])
  if (input.parentID) {
    sessions.set(input.parentID, { id: input.parentID, agent: "auto", parentID: "root" })
    sessions.set("root", { id: "root", agent: "auto" })
  }

  const created: unknown[] = []
  const prompts: unknown[] = []
  const interrupted: string[] = []
  const worktrees: unknown[] = []
  const removedWorktrees: unknown[] = []
  const moved: unknown[] = []
  let waits = 0

  const context: DelegateSessionContext = {
    worktree: {
      create: async (value) => {
        worktrees.push(value)
        return { directory: value.directory ?? "generated" }
      },
      remove: async (value) => {
        removedWorktrees.push(value)
      },
    },
    session: {
      get: async ({ sessionID }) => sessions.get(sessionID),
      create: async (value) => {
        const id = created.length === 0 ? "child" : `child-${created.length + 1}`
        const info = {
          id,
          agent: value.agent,
          parentID: value.parentID,
          model: value.model,
          location: value.location,
        }
        sessions.set(id, info)
        created.push(value)
        return info
      },
      prompt: async (value) => {
        prompts.push(value)
      },
      wait: async ({ sessionID }) => {
        const index = waits++
        await input.wait?.(sessionID, index)
      },
      context: async ({ sessionID }) =>
        typeof input.messages === "function" ? input.messages(sessionID) : (input.messages ?? []),
      interrupt: async ({ sessionID }) => {
        interrupted.push(sessionID)
      },
      move: async (value) => {
        moved.push(value)
      },
    },
  }

  return { context, created, prompts, interrupted, worktrees, removedWorktrees, moved }
}

describe("delegate input", () => {
  it("requires a brief and defaults the role", () => {
    expect(parseDelegateInput({ brief: " do it " })).toMatchObject({
      role: "worker",
      brief: "do it",
    })
    expect(parseDelegateInput({ role: "scout", brief: "map" })).toMatchObject({ role: "scout" })
    expect(parseDelegateInput({ role: "nope", brief: "x" })).toMatchObject({ role: "worker" })
    expect(parseDelegateInput({ role: "worker" })).toBeUndefined()
  })

  it("clamps a task effort and ignores anything else", () => {
    expect(parseDelegateInput({ brief: "x", effort: 9 })).toMatchObject({ effort: 5 })
    expect(parseDelegateInput({ brief: "x", effort: -2 })).toMatchObject({ effort: 0 })
    expect(parseDelegateInput({ brief: "x", effort: 2.4 })).toMatchObject({ effort: 2 })
    expect(parseDelegateInput({ brief: "x", effort: "high" })).not.toHaveProperty("effort")
  })

  it("keeps only string lists", () => {
    expect(
      parseDelegateInput({ brief: "x", files: ["a.ts", 3, ""], verify: ["npm test", null] }),
    ).toMatchObject({ files: ["a.ts"], verify: ["npm test"] })
    expect(
      parseDelegateInput({
        brief: "x",
        limits: { deny: ["webfetch", 3], commands: ["git", ""] },
      }),
    ).toMatchObject({ limits: { deny: ["webfetch"], commands: ["git"] } })
    expect(parseDelegateInput({ brief: "x", limits: { deny: [] } })?.limits).toBeUndefined()
  })

  it("writes a brief with the goal, ownership, acceptance and the report contract", () => {
    const text = briefText({
      role: "worker",
      brief: "Add the refresh path",
      files: ["src/auth/client.ts"],
      acceptance: "one refresh",
      verify: ["npm test -- auth"],
    })

    expect(text).toContain("Goal: Add the refresh path")
    expect(text).toContain("Owned files: src/auth/client.ts")
    expect(text).toContain("Acceptance: one refresh")
    expect(text).toContain("Verify with: npm test -- auth")
    expect(text).toContain('"status":"done|blocked"')
  })

  it("reads the last assistant report and parses its JSON", () => {
    const messages = [
      { type: "assistant", content: [{ type: "text", text: "first" }] },
      { type: "assistant", content: [{ type: "tool", name: "read" }] },
      { type: "assistant", content: [{ type: "text", text: '{"status":"done","summary":"ok"}' }] },
    ]

    expect(lastReport(messages)).toEqual({
      text: '{"status":"done","summary":"ok"}',
      data: { status: "done", summary: "ok" },
    })
    expect(lastReport([{ type: "assistant", content: [{ type: "text", text: "plain" }] }])).toEqual(
      { text: "plain" },
    )
    expect(lastReport([])).toBeUndefined()
  })
})

describe("delegating a task", () => {
  it("creates a child with the role agent, the routed model and the parent location", async () => {
    const test = harness({
      messages: [
        {
          type: "assistant",
          content: [{ type: "text", text: '{"status":"done","summary":"ok"}' }],
        },
      ],
    })

    const result = await delegateTask(test.context, options, "caller", {
      role: "worker",
      brief: "Add the refresh path",
      files: ["src/auth/client.ts"],
      acceptance: "one refresh",
      verify: ["npm test -- auth"],
    })

    expect(test.created).toHaveLength(1)
    expect(test.created[0]).toMatchObject({
      parentID: "caller",
      agent: "auto-worker",
      title: "worker: Add the refresh path",
      model: { providerID: "free-provider", id: "free-big" },
      location: { directory: "C:/repo" },
    })
    expect(test.prompts).toHaveLength(1)
    expect(String((test.prompts[0] as { text: string }).text)).toContain("Owned files")
    expect(result).toMatchObject({
      sessionID: "child",
      role: "worker",
      status: "done",
      data: { status: "done", summary: "ok" },
    })
  })

  it("passes the task effort to the model router, or the role's own", async () => {
    const test = harness({})
    const seen: Array<number | undefined> = []
    const modelFor = (_role: string, effort?: number) => {
      seen.push(effort)
      return { providerID: "p", id: "m" }
    }

    await delegateTask(test.context, { ...options, modelFor }, "caller", {
      role: "worker",
      brief: "x",
      files: [],
      verify: [],
      effort: 4,
    })
    await delegateTask(test.context, { ...options, modelFor, effortFor: () => 1 }, "caller", {
      role: "worker",
      brief: "x",
      files: [],
      verify: [],
    })

    expect(seen).toEqual([4, 1])
  })

  it("refuses a caller that is not the Auto conductor", async () => {
    const test = harness({ agent: "build" })

    const result = await delegateTask(test.context, options, "caller", {
      role: "worker",
      brief: "x",
      files: [],
      verify: [],
    })

    expect(result.status).toBe("rejected")
    expect(test.created).toEqual([])
  })

  it("refuses to delegate below the maximum depth", async () => {
    const test = harness({ parentID: "mid" })

    // caller -> mid -> auto means a depth of 2 already.
    expect(await sessionDepth(test.context, "caller")).toBe(2)
    const result = await delegateTask(test.context, options, "caller", {
      role: "worker",
      brief: "x",
      files: [],
      verify: [],
    })

    expect(result).toMatchObject({ status: "rejected", error: "delegation depth 2 is the maximum" })
  })

  it("interrupts a child that never finishes", async () => {
    const test = harness({ wait: () => new Promise(() => {}) })

    const result = await delegateTask({ ...test.context }, { ...options, timeoutMs: 5 }, "caller", {
      role: "worker",
      brief: "x",
      files: [],
      verify: [],
    })

    expect(result.status).toBe("failed")
    expect(result.error).toBe("the subagent timed out")
    expect(test.interrupted).toEqual(["child"])
  })

  it("runs a writer in its own worktree and keeps it on success", async () => {
    const test = harness({})

    const result = await delegateTask(
      test.context,
      { ...options, worktreeFor: (role) => role === "worker" },
      "caller",
      { role: "worker", brief: "edit", files: ["a.ts"], verify: [] },
    )

    expect(test.worktrees).toHaveLength(1)
    const worktree = test.worktrees[0] as { projectID: string; directory: string }
    expect(worktree.projectID).toBe("proj")
    expect(worktree.directory).toContain("repo-auto-worker-")

    expect(test.moved).toEqual([{ sessionID: "child", directory: worktree.directory }])
    expect(result.worktree).toBe(worktree.directory)
    expect(test.removedWorktrees).toEqual([])
  })

  it("isolates a writer only when another writer already runs", async () => {
    const test = harness({})
    const activeWriters = { value: 1 }
    const seen: Array<{ parallel: boolean; active: number }> = []

    await delegateTask(
      test.context,
      {
        ...options,
        activeWriters,
        worktreeFor: (_role, parallel) => {
          seen.push({ parallel, active: activeWriters.value })
          return false
        },
      },
      "caller",
      { role: "worker", brief: "edit", files: [], verify: [] },
    )

    expect(seen).toEqual([{ parallel: true, active: 2 }])
    expect(activeWriters.value).toBe(1)
  })

  it("never isolates a reader and never counts it as a writer", async () => {
    const test = harness({})
    const activeWriters = { value: 1 }
    const seen: boolean[] = []

    await delegateTask(
      test.context,
      {
        ...options,
        activeWriters,
        worktreeFor: (_role, parallel) => {
          seen.push(parallel)
          return false
        },
      },
      "caller",
      { role: "scout", brief: "map", files: [], verify: [] },
    )

    expect(seen).toEqual([false])
    expect(activeWriters.value).toBe(1)
  })

  it("skips the worktree outside a git checkout", async () => {
    const test = harness({})

    const result = await delegateTask(
      test.context,
      { ...options, gitWorkspace: () => false, worktreeFor: () => true },
      "caller",
      { role: "worker", brief: "edit", files: ["a.ts"], verify: [] },
    )

    expect(test.worktrees).toEqual([])
    expect(test.moved).toEqual([])
    expect(result.status).toBe("done")
  })

  it("removes the worktree without force when the task fails", async () => {
    const test = harness({
      wait: async () => {
        throw new Error("child failed")
      },
    })

    const result = await delegateTask(
      test.context,
      { ...options, worktreeFor: () => true },
      "caller",
      { role: "worker", brief: "edit", files: [], verify: [] },
    )

    expect(result.status).toBe("failed")
    expect(result.error).toBe("child failed")
    expect(test.removedWorktrees).toEqual([
      {
        projectID: "proj",
        directory: expect.stringContaining("repo-auto-worker-"),
        force: false,
      },
    ])
  })

  it("commits the worktree and records the branch", async () => {
    const test = harness({})
    const commits: unknown[] = []

    const result = await delegateTask(
      test.context,
      {
        ...options,
        worktreeFor: () => true,
        commit: async (input) => {
          commits.push(input)
          return { committed: true, branch: "auto/task" }
        },
      },
      "caller",
      { role: "worker", brief: "edit", title: "task", files: [], verify: [] },
    )

    expect(commits).toEqual([
      {
        directory: expect.stringContaining("repo-auto-worker-"),
        branch: expect.stringMatching(/^worker-/),
        message: "auto: task",
      },
    ])
    expect(result).toMatchObject({ status: "done", branch: "auto/task", committed: true })
    expect(test.removedWorktrees).toEqual([])
  })

  it("keeps the worktree when the commit fails", async () => {
    const test = harness({})

    const result = await delegateTask(
      test.context,
      {
        ...options,
        worktreeFor: () => true,
        commit: async () => ({ committed: false, branch: "worker-x", error: "hook failed" }),
      },
      "caller",
      { role: "worker", brief: "edit", files: [], verify: [] },
    )

    expect(result).toMatchObject({
      status: "failed",
      branch: "worker-x",
      error: "could not commit the worktree: hook failed",
    })
    expect(result.worktree).toBeDefined()
    expect(test.removedWorktrees).toEqual([])
  })

  it("lets one call opt out of isolation", async () => {
    const test = harness({})

    await delegateTask(test.context, { ...options, worktreeFor: () => true }, "caller", {
      role: "worker",
      brief: "edit",
      files: [],
      verify: [],
      worktree: false,
    })

    expect(test.worktrees).toEqual([])
    expect(test.created[0]).toMatchObject({ location: { directory: "C:/repo" } })
  })
})

describe("delegation limits", () => {
  interface Rule {
    action: string
    resource: string
    effect: string
  }
  const permissionsOf = (value: unknown): Rule[] =>
    (value as { permissions?: Rule[] }).permissions ?? []

  it("enforces the owned files on edit, not on read", async () => {
    const test = harness({})

    await delegateTask(test.context, options, "caller", {
      role: "worker",
      brief: "edit",
      files: ["src/auth/client.ts"],
      verify: [],
    })

    const rules = permissionsOf(test.created[0])
    expect(rules).toContainEqual({ action: "edit", resource: "*", effect: "deny" })
    expect(rules).toContainEqual({
      action: "edit",
      resource: "src/auth/client.ts",
      effect: "allow",
    })
    expect(rules.some((rule) => rule.action === "read")).toBe(false)
  })

  it("writes the enforced limits into the brief", async () => {
    const test = harness({})

    await delegateTask(test.context, options, "caller", {
      role: "worker",
      brief: "edit",
      files: ["src/a.ts"],
      verify: ["npm test"],
      limits: { deny: ["webfetch"], commands: ["git"] },
    })

    const text = (test.prompts[0] as { text: string }).text
    expect(text).toContain("Editing is enforced to these paths")
    expect(text).toContain("Denied tools (enforced): webfetch")
    expect(text).toContain("Shell commands allowed (enforced): git")
  })

  it("always allows the verification commands", async () => {
    const test = harness({})

    await delegateTask(test.context, options, "caller", {
      role: "worker",
      brief: "edit",
      files: [],
      verify: ["npm test -- auth"],
      limits: { commands: ["git"] },
    })

    const rules = permissionsOf(test.created[0])
    expect(rules).toContainEqual({ action: "shell", resource: "git *", effect: "allow" })
    expect(rules).toContainEqual({
      action: "shell",
      resource: "npm test -- auth *",
      effect: "allow",
    })
  })

  it("lets a reviewer run only its verification commands", async () => {
    const test = harness({})

    await delegateTask(test.context, options, "caller", {
      role: "reviewer",
      brief: "review",
      files: [],
      verify: ["npm test", "tsc -p src"],
    })

    expect(permissionsOf(test.created[0])).toEqual([
      { action: "shell", resource: "*", effect: "deny" },
      { action: "shell", resource: "npm test *", effect: "allow" },
      { action: "shell", resource: "tsc -p src *", effect: "allow" },
      { action: "bash", resource: "*", effect: "deny" },
      { action: "bash", resource: "npm test *", effect: "allow" },
      { action: "bash", resource: "tsc -p src *", effect: "allow" },
    ])
  })

  it("does not open edit for a read-only role", async () => {
    const test = harness({})

    await delegateTask(test.context, options, "caller", {
      role: "reviewer",
      brief: "review",
      files: ["src/a.ts"],
      verify: [],
      limits: { deny: ["webfetch"] },
    })

    expect(permissionsOf(test.created[0])).toEqual([
      { action: "webfetch", resource: "*", effect: "deny" },
    ])
  })
})

describe("escalation and best-of-N", () => {
  const ladder = [
    { model: "p/weak", quality: 1, cost: 0 },
    { model: "p/mid", quality: 2, cost: 0 },
    { model: "p/strong", quality: 3, cost: 0 },
  ]
  const report = [
    { type: "assistant", content: [{ type: "text", text: '{"status":"done","summary":"ok"}' }] },
  ]

  it("retries on the next ladder rung in the same worktree", async () => {
    const test = harness({
      messages: report,
      wait: async (_session, index) => {
        if (index === 0) throw new Error("tests failed")
      },
    })

    const result = await delegateTask(
      test.context,
      {
        ...options,
        modelFor: () => ({ providerID: "p", id: "weak" }),
        ladderFor: () => ladder,
        worktreeFor: () => true,
      },
      "caller",
      { role: "worker", brief: "fix it", files: [], verify: [] },
    )

    expect(test.created).toHaveLength(2)
    expect(test.created.map((value) => (value as { model?: unknown }).model)).toEqual([
      { providerID: "p", id: "weak" },
      { providerID: "p", id: "mid" },
    ])
    // The retry reuses the checkout instead of paying for a second one.
    expect(test.worktrees).toHaveLength(1)
    expect(
      new Set(test.moved.map((value) => (value as { directory: string }).directory)).size,
    ).toBe(1)
    expect(result).toMatchObject({
      status: "done",
      attempts: 2,
      models: ["p/weak", "p/mid"],
    })
    expect((test.prompts[1] as { text: string }).text).toContain("Attempt 1 failed: tests failed")
  })

  it("raises the effort variant on a retry", async () => {
    const test = harness({
      messages: report,
      wait: async (_session, index) => {
        if (index === 0) throw new Error("failed")
      },
    })
    const efforts: Array<number | undefined> = []

    await delegateTask(
      test.context,
      {
        ...options,
        effortFor: () => 2,
        modelFor: (_role, effort) => {
          efforts.push(effort)
          return { providerID: "p", id: "weak" }
        },
        variantFor: (model, effort) => `${model.id}-${effort}`,
        ladderFor: () => ladder,
      },
      "caller",
      { role: "worker", brief: "fix it", files: [], verify: [] },
    )

    expect(efforts).toEqual([2])
    expect(test.created.map((value) => (value as { model?: unknown }).model)).toEqual([
      { providerID: "p", id: "weak" },
      { providerID: "p", id: "mid", variant: "mid-3" },
    ])
  })

  it("stops at the escalation cap and removes the worktree", async () => {
    const test = harness({
      wait: async () => {
        throw new Error("always fails")
      },
    })

    const result = await delegateTask(
      test.context,
      {
        ...options,
        modelFor: () => ({ providerID: "p", id: "weak" }),
        ladderFor: () => ladder,
        worktreeFor: () => true,
      },
      "caller",
      { role: "worker", brief: "fix it", files: [], verify: [] },
    )

    // First attempt plus two escalations.
    expect(test.created).toHaveLength(3)
    expect(result).toMatchObject({
      status: "failed",
      attempts: 3,
      models: ["p/weak", "p/mid", "p/strong"],
    })
    expect(test.removedWorktrees).toHaveLength(1)
  })

  it("escalates when the child finishes but reports blocked work", async () => {
    const test = harness({
      messages: (sessionID) =>
        sessionID === "child"
          ? [
              {
                type: "assistant",
                content: [
                  { type: "text", text: '{"status":"blocked","blockers":["missing API key"]}' },
                ],
              },
            ]
          : report,
    })

    const result = await delegateTask(
      test.context,
      {
        ...options,
        modelFor: () => ({ providerID: "p", id: "weak" }),
        ladderFor: () => ladder,
      },
      "caller",
      { role: "worker", brief: "fix it", files: [], verify: [] },
    )

    expect(test.created).toHaveLength(2)
    expect(result).toMatchObject({ status: "done", attempts: 2, data: { status: "done" } })
    expect((test.prompts[1] as { text: string }).text).toContain(
      "the report is blocked: missing API key",
    )
  })

  it("does not escalate without a ladder", async () => {
    const test = harness({
      wait: async () => {
        throw new Error("nope")
      },
    })

    const result = await delegateTask(test.context, options, "caller", {
      role: "worker",
      brief: "x",
      files: [],
      verify: [],
    })

    expect(test.created).toHaveLength(1)
    expect(result).toMatchObject({ status: "failed", attempts: 1 })
  })

  it("runs several read-only candidates and keeps the best report", async () => {
    const test = harness({
      messages: (sessionID) =>
        sessionID === "child"
          ? [
              {
                type: "assistant",
                content: [
                  {
                    type: "text",
                    text: '{"verdict":"fail","findings":[{"severity":"blocker","issue":"bug"}]}',
                  },
                ],
              },
            ]
          : [
              {
                type: "assistant",
                content: [{ type: "text", text: '{"verdict":"pass","findings":[]}' }],
              },
            ],
    })

    const result = await delegateTask(
      test.context,
      { ...options, candidatesFor: () => 3 },
      "caller",
      { role: "reviewer", brief: "review the diff", files: [], verify: [] },
    )

    expect(test.created).toHaveLength(3)
    expect(result.sessionID).toBe("child-2")
    expect(result.attempts).toBe(3)
    expect(result.selection?.chosen).toBe("child-2")
    expect(result.selection?.ranked[0]).toBe("child-2")
    expect(result.selection?.reason).toBe("passing tests")
    expect(result.selection?.idea).toContain("Keep your patch child-2")
  })

  it("never fans out a writer", async () => {
    const test = harness({})

    await delegateTask(test.context, { ...options, candidatesFor: () => 3 }, "caller", {
      role: "worker",
      brief: "edit",
      files: [],
      verify: [],
    })

    expect(test.created).toHaveLength(1)
  })

  it("never fans out when the role has a worktree", async () => {
    const test = harness({})

    await delegateTask(
      test.context,
      { ...options, candidatesFor: () => 3, worktreeFor: () => true },
      "caller",
      { role: "reviewer", brief: "review", files: [], verify: [] },
    )

    expect(test.created).toHaveLength(1)
  })

  it("plans N children only for a read-only fan-out", () => {
    const fanOut = { ...options, candidatesFor: () => 3 }

    expect(plannedCandidates(fanOut, "reviewer")).toBe(3)
    expect(plannedCandidates(fanOut, "scout")).toBe(3)
    expect(plannedCandidates(fanOut, "worker")).toBe(1)
    expect(plannedCandidates({ ...options, candidatesFor: () => 9 }, "planner")).toBe(3)
    expect(plannedCandidates(options, "reviewer")).toBe(1)
  })
})

describe("repair loop", () => {
  const text = (value: unknown) => [
    { type: "assistant", content: [{ type: "text", text: JSON.stringify(value) }] },
  ]
  const done = text({ status: "done", summary: "first" })
  const fixed = text({ status: "done", summary: "fixed" })
  const reviewFail = text({
    verdict: "fail",
    findings: [{ severity: "blocker", file: "a.ts", issue: "off by one", fix: "use +1" }],
  })
  const reviewPass = text({ verdict: "pass", findings: [] })

  it("reads the blocking findings of a review", () => {
    expect(reviewFindings({ verdict: "pass", findings: [] })).toBeUndefined()
    expect(reviewFindings({ verdict: "fail", findings: [] })).toContain(
      "without a specific finding",
    )
    expect(
      reviewFindings({
        verdict: "fail",
        findings: [
          { severity: "blocker", file: "a.ts", issue: "bug", fix: "patch" },
          { severity: "minor", file: "b.ts", issue: "style" },
          { severity: "major", issue: "risk" },
        ],
      }),
    ).toBe("- [blocker] a.ts: bug (fix: patch)\n- [major] ?: risk")
  })

  it("sends the findings back to the same worker and commits the fix", async () => {
    const workerReports = [done, fixed]
    const test = harness({
      messages: (sessionID) => {
        if (sessionID === "child") return workerReports.shift() ?? fixed
        return sessionID === "child-2" ? reviewFail : reviewPass
      },
    })
    const commits: unknown[] = []

    const result = await delegateTask(
      test.context,
      {
        ...options,
        worktreeFor: () => true,
        reviewFor: () => true,
        repairs: 3,
        commit: async (input) => {
          commits.push(input)
          return { committed: true, branch: "auto/task" }
        },
      },
      "caller",
      { role: "worker", brief: "fix the bug", title: "task", files: ["a.ts"], verify: [] },
    )

    // One worker session, two reviewer sessions, and the worker prompted twice.
    expect(test.created).toHaveLength(3)
    expect((test.created[1] as { agent: string }).agent).toBe("auto-reviewer")
    // The review runs under its own agent rules, never the worker's limits.
    expect((test.created[1] as { permissions?: unknown }).permissions).toBeUndefined()
    expect(test.prompts).toHaveLength(4)
    expect((test.prompts[2] as { sessionID: string }).sessionID).toBe("child")
    expect((test.prompts[2] as { text: string }).text).toContain("off by one")
    // The attempt commits, then the repair commits on the same branch.
    expect(commits).toHaveLength(2)
    expect(result).toMatchObject({ status: "done", committed: true, branch: "auto/task" })
  })

  it("fails after the repair cap instead of accepting a blocked review", async () => {
    const test = harness({
      messages: (sessionID) => (sessionID === "child" ? done : reviewFail),
    })

    const result = await delegateTask(
      test.context,
      { ...options, reviewFor: () => true, repairs: 2 },
      "caller",
      { role: "worker", brief: "fix the bug", files: [], verify: [] },
    )

    // One worker prompt plus two fixes, and two reviews.
    expect(test.prompts).toHaveLength(5)
    expect(result.status).toBe("failed")
    expect(result.error).toContain("repairs did not fix the review")
  })

  it("does not blame the worker when the review cannot run", async () => {
    const test = harness({
      messages: done,
      wait: async (_session, index) => {
        if (index === 1) throw new Error("reviewer crashed")
      },
    })

    const result = await delegateTask(
      test.context,
      { ...options, reviewFor: () => true, repairs: 3 },
      "caller",
      { role: "worker", brief: "fix the bug", files: [], verify: [] },
    )

    expect(result).toMatchObject({ status: "done", data: { summary: "first" } })
    expect(test.prompts).toHaveLength(2)
  })
})

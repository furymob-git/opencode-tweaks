import { describe, expect, it } from "vitest"
import {
  briefText,
  type DelegateOptions,
  type DelegateSessionContext,
  delegateTask,
  lastReport,
  parseDelegateInput,
  sessionDepth,
} from "./delegate"

const options: DelegateOptions = {
  agentFor: (role) => `auto-${role}`,
  modelFor: () => ({ providerID: "free-provider", id: "free-big" }),
}

function harness(input: {
  agent?: string
  parentID?: string
  messages?: unknown[]
  wait?: () => Promise<unknown>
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
        const info = {
          id: "child",
          agent: value.agent,
          parentID: value.parentID,
          model: value.model,
          location: value.location,
        }
        sessions.set("child", info)
        created.push(value)
        return info
      },
      prompt: async (value) => {
        prompts.push(value)
      },
      wait: input.wait ?? (async () => {}),
      context: async () => input.messages ?? [],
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

  it("keeps only string lists", () => {
    expect(
      parseDelegateInput({ brief: "x", files: ["a.ts", 3, ""], verify: ["npm test", null] }),
    ).toMatchObject({ files: ["a.ts"], verify: ["npm test"] })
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

    expect(test.created).toEqual([
      {
        parentID: "caller",
        agent: "auto-worker",
        title: "worker: Add the refresh path",
        model: { providerID: "free-provider", id: "free-big" },
        location: { directory: "C:/repo" },
      },
    ])
    expect(test.prompts).toHaveLength(1)
    expect(String((test.prompts[0] as { text: string }).text)).toContain("Owned files")
    expect(result).toMatchObject({
      sessionID: "child",
      role: "worker",
      status: "done",
      data: { status: "done", summary: "ok" },
    })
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

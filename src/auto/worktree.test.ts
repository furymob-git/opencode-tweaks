import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  cleanupWorktree,
  prepareWorktree,
  type WorktreeContext,
  worktreeID,
  worktreePath,
} from "./worktree"

function harness(options: { removeFails?: boolean } = {}) {
  const created: unknown[] = []
  const removed: unknown[] = []

  const context: WorktreeContext = {
    worktree: {
      create: async (input) => {
        created.push(input)
        return { directory: input.directory ?? "generated" }
      },
      remove: async (input) => {
        removed.push(input)
        if (options.removeFails) throw new Error("dirty worktree")
      },
    },
  }

  return { context, created, removed }
}

describe("worktree paths", () => {
  it("stays a sibling of the workspace", () => {
    expect(worktreePath("C:\\repo", "w")).toBe("C:\\repo-auto-w")
    expect(worktreePath("C:\\repo\\", "w")).toBe("C:\\repo-auto-w")
    expect(worktreePath("/home/me/repo", "w")).toBe(join("/home/me", "repo-auto-w"))
  })

  it("gives each task a distinct ID", () => {
    const first = worktreeID("ses_abc123456", "worker", "task one")
    const second = worktreeID("ses_abc123456", "worker", "task two")

    expect(first).not.toBe(second)
    expect(first.startsWith("worker-")).toBe(true)
    expect(worktreeID("ses_abc123456", "worker", "task one")).toBe(first)
    expect(first).toMatch(/^[a-z]+-[a-z0-9]+-[a-zA-Z0-9]+$/)
  })
})

describe("worktree lifecycle", () => {
  it("creates a worktree for the project from the workspace", async () => {
    const test = harness()

    const ref = await prepareWorktree(test.context, {
      projectID: "proj",
      sourceDirectory: "C:\\repo",
      id: "w",
    })

    expect(test.created).toEqual([{ projectID: "proj", directory: "C:\\repo-auto-w", name: "w" }])
    expect(ref.directory).toBe("C:\\repo-auto-w")
  })

  it("keeps a worktree when asked", async () => {
    const test = harness()
    expect(
      await cleanupWorktree(test.context, {
        projectID: "proj",
        directory: "C:\\repo-auto-w",
        keep: true,
      }),
    ).toBe("kept")
    expect(test.removed).toEqual([])
  })

  it("removes without force", async () => {
    const test = harness()
    expect(
      await cleanupWorktree(test.context, {
        projectID: "proj",
        directory: "C:\\repo-auto-w",
        keep: false,
      }),
    ).toBe("removed")
    expect(test.removed).toEqual([
      { projectID: "proj", directory: "C:\\repo-auto-w", force: false },
    ])
  })

  it("reports a refusal instead of forcing a dirty worktree", async () => {
    const test = harness({ removeFails: true })
    expect(
      await cleanupWorktree(test.context, {
        projectID: "proj",
        directory: "C:\\repo-auto-w",
        keep: false,
      }),
    ).toBe("failed")
  })
})

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  checkoutRoot,
  cleanupWorktree,
  isGitWorkspace,
  linkNodeModules,
  prepareWorktree,
  unlinkNodeModules,
  type WorktreeContext,
  worktreeID,
  worktreePath,
} from "./worktree"

describe("git workspace detection", () => {
  const flat = (path: string) => path.replaceAll("\\", "/")

  it("only accepts the directory itself as a checkout", () => {
    const exists = (path: string) => flat(path) === "C:/repo/.git"
    expect(isGitWorkspace("C:/repo", exists)).toBe(true)
    // An ancestor repository is deliberately not considered.
    expect(isGitWorkspace("C:/repo/src/lab", exists)).toBe(false)
    expect(isGitWorkspace("C:/other", exists)).toBe(false)
  })

  it("accepts a .git file, as a linked worktree has", () => {
    expect(isGitWorkspace("C:/wt", (path) => flat(path) === "C:/wt/.git")).toBe(true)
  })
})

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
    expect(ref).toEqual({ directory: "C:\\repo-auto-w", checkout: "C:\\repo-auto-w" })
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

describe("checkout and shared dependencies", () => {
  function temp(): string {
    return mkdtempSync(join(tmpdir(), "auto-worktree-"))
  }

  it("finds the checkout nested inside the created directory", () => {
    const root = temp()
    const outer = join(root, "outer")
    const inner = join(outer, "inner")
    mkdirSync(inner, { recursive: true })
    writeFileSync(join(inner, ".git"), "gitdir: elsewhere")

    expect(checkoutRoot(outer)).toBe(inner)
    expect(checkoutRoot(inner)).toBe(inner)
    expect(checkoutRoot(join(root, "missing"))).toBe(join(root, "missing"))

    rmSync(root, { recursive: true, force: true })
  })

  it("links node_modules and unlinks only the link", () => {
    const root = temp()
    const source = join(root, "repo")
    const checkout = join(root, "worktree")
    mkdirSync(join(source, "node_modules", "pkg"), { recursive: true })
    writeFileSync(join(source, "node_modules", "pkg", "index.js"), "x")
    mkdirSync(checkout, { recursive: true })

    expect(linkNodeModules(checkout, source)).toBe("linked")
    expect(existsSync(join(checkout, "node_modules", "pkg", "index.js"))).toBe(true)
    expect(linkNodeModules(checkout, source)).toBe("skipped")

    expect(unlinkNodeModules(checkout)).toBe(true)
    expect(existsSync(join(checkout, "node_modules"))).toBe(false)
    expect(existsSync(join(source, "node_modules", "pkg", "index.js"))).toBe(true)
    expect(unlinkNodeModules(checkout)).toBe(false)

    rmSync(root, { recursive: true, force: true })
  })

  it("never removes a real node_modules directory", () => {
    const root = temp()
    const checkout = join(root, "worktree")
    mkdirSync(join(checkout, "node_modules", "real"), { recursive: true })

    expect(unlinkNodeModules(checkout)).toBe(false)
    expect(existsSync(join(checkout, "node_modules", "real"))).toBe(true)

    rmSync(root, { recursive: true, force: true })
  })

  it("skips when the main checkout has no dependencies", () => {
    const root = temp()
    const source = join(root, "repo")
    const checkout = join(root, "worktree")
    mkdirSync(source, { recursive: true })
    mkdirSync(checkout, { recursive: true })

    expect(linkNodeModules(checkout, source)).toBe("skipped")

    rmSync(root, { recursive: true, force: true })
  })
})

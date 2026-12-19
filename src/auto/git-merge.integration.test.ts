import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { gitMergeOps, processRunner } from "./git-merge"
import { runMergeQueue } from "./merge"

const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
})()

describe.skipIf(!hasGit)("merge queue against a real repository", () => {
  it("rebases a branch on a moved base and fast-forwards it", async () => {
    const root = mkdtempSync(join(tmpdir(), "auto-git-"))
    const repo = join(root, "repo")
    const worktree = join(root, "wt")

    try {
      mkdirSync(repo)
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString().trim()

      git("init", "-q")
      git("config", "user.email", "auto@example.test")
      git("config", "user.name", "Auto Test")
      writeFileSync(join(repo, "a.txt"), "a\n")
      git("add", ".")
      git("commit", "-q", "-m", "initial")

      git("worktree", "add", "-q", "-b", "auto/task", worktree)
      writeFileSync(join(worktree, "b.txt"), "b\n")
      execFileSync("git", ["add", "."], { cwd: worktree })
      execFileSync("git", ["commit", "-q", "-m", "task"], { cwd: worktree })

      // The base moves after the task branched: a preview stays clean but a
      // fast-forward no longer works, which is exactly why the queue rebases.
      writeFileSync(join(repo, "c.txt"), "c\n")
      git("add", ".")
      git("commit", "-q", "-m", "base moves")

      const report = await runMergeQueue(
        gitMergeOps({
          run: processRunner(),
          baseDirectory: repo,
          worktreeFor: () => worktree,
          verify: ["git status"],
        }),
        [{ id: "task", branch: "auto/task", files: ["b.txt"], worktree }],
      )

      expect(report.failed).toBeUndefined()
      expect(report.merged).toEqual(["task"])
      expect(existsSync(join(repo, "b.txt"))).toBe(true)
      expect(existsSync(join(repo, "c.txt"))).toBe(true)
    } finally {
      try {
        execFileSync("git", ["worktree", "remove", "--force", worktree], {
          cwd: repo,
          stdio: "ignore",
        })
      } catch {
        // Already gone.
      }
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})

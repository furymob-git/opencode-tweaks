import { describe, expect, it } from "vitest"
import { worktreeCommitter } from "./commit"
import type { CommandResult, CommandRunner } from "./git-merge"

function scripted(results: Record<string, CommandResult> = {}) {
  const calls: string[] = []
  const run: CommandRunner = async (command, cwd) => {
    const key = command.join(" ")
    calls.push(`${key} @ ${cwd}`)
    return results[key] ?? { code: 0, stdout: "", stderr: "" }
  }
  return { run, calls }
}

const input = { directory: "C:/wt/a", branch: "auto/t1", message: "auto: t1" }

describe("worktree committer", () => {
  it("switches a detached checkout to the task branch and commits", async () => {
    const test = scripted({
      "git rev-parse --abbrev-ref HEAD": { code: 0, stdout: "HEAD\n", stderr: "" },
      "git diff --cached --quiet": { code: 1, stdout: "", stderr: "" },
    })

    expect(await worktreeCommitter(test.run)(input)).toEqual({
      committed: true,
      branch: "auto/t1",
    })
    expect(test.calls).toEqual([
      "git rev-parse --abbrev-ref HEAD @ C:/wt/a",
      "git switch -C auto/t1 @ C:/wt/a",
      "git add -A @ C:/wt/a",
      "git diff --cached --quiet @ C:/wt/a",
      "git commit -m auto: t1 --no-verify @ C:/wt/a",
    ])
  })

  it("keeps the current branch when the checkout has one", async () => {
    const test = scripted({
      "git rev-parse --abbrev-ref HEAD": { code: 0, stdout: "worker-x\n", stderr: "" },
      "git diff --cached --quiet": { code: 1, stdout: "", stderr: "" },
    })

    expect(await worktreeCommitter(test.run)(input)).toEqual({
      committed: true,
      branch: "worker-x",
    })
    expect(test.calls).not.toContain("git switch -C auto/t1 @ C:/wt/a")
  })

  it("reports no commit when nothing changed", async () => {
    const test = scripted({
      "git rev-parse --abbrev-ref HEAD": { code: 0, stdout: "worker-x\n", stderr: "" },
    })

    expect(await worktreeCommitter(test.run)(input)).toEqual({
      committed: false,
      branch: "worker-x",
    })
    expect(test.calls).not.toContain("git commit -m auto: t1 --no-verify @ C:/wt/a")
  })

  it("returns the error when the branch cannot be created", async () => {
    const test = scripted({
      "git rev-parse --abbrev-ref HEAD": { code: 0, stdout: "HEAD\n", stderr: "" },
      "git switch -C auto/t1": { code: 128, stdout: "", stderr: "already checked out" },
    })

    expect(await worktreeCommitter(test.run)(input)).toEqual({
      committed: false,
      branch: "auto/t1",
      error: "already checked out",
    })
  })

  it("returns the error when the commit fails", async () => {
    const test = scripted({
      "git rev-parse --abbrev-ref HEAD": { code: 0, stdout: "worker-x\n", stderr: "" },
      "git diff --cached --quiet": { code: 1, stdout: "", stderr: "" },
      "git commit -m auto: t1 --no-verify": { code: 1, stdout: "", stderr: "hook failed" },
    })

    expect(await worktreeCommitter(test.run)(input)).toEqual({
      committed: false,
      branch: "worker-x",
      error: "hook failed",
    })
  })
})

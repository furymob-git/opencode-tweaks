import { describe, expect, it } from "vitest"
import {
  argv,
  type CommandResult,
  type CommandRunner,
  gitMergeOps,
  parseMergeTree,
} from "./git-merge"
import type { MergeCandidate } from "./merge"

const base = "C:/integration"
const candidate: MergeCandidate = {
  id: "a",
  branch: "auto/a",
  files: ["package-lock.json"],
  worktree: "C:/wt/a",
}

function scripted(results: Record<string, CommandResult> = {}) {
  const calls: string[] = []
  const run: CommandRunner = async (command, cwd) => {
    const key = command.join(" ")
    calls.push(`${key} @ ${cwd}`)
    return results[key] ?? { code: 0, stdout: "", stderr: "" }
  }
  return { run, calls }
}

function ops(run: CommandRunner, overrides: Partial<Parameters<typeof gitMergeOps>[0]> = {}) {
  return gitMergeOps({
    run,
    baseDirectory: base,
    worktreeFor: (entry) => entry.worktree,
    install: ["npm"],
    ...overrides,
  })
}

describe("git helpers", () => {
  it("parses merge-tree conflicts after the tree id", () => {
    expect(parseMergeTree(`${"a".repeat(40)}\nsrc/a.ts\nsrc/b.ts\n`)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ])
    expect(parseMergeTree("src/a.ts\n")).toEqual(["src/a.ts"])
    expect(parseMergeTree("")).toEqual([])
  })

  it("splits argv without a shell", () => {
    expect(argv("npm  run   typecheck")).toEqual(["npm", "run", "typecheck"])
    expect(argv("")).toEqual([])
  })
})

describe("git merge ops", () => {
  it("previews a clean merge", async () => {
    const test = scripted()
    expect(await ops(test.run).preview(candidate)).toEqual({ clean: true, conflicts: [] })
    expect(test.calls).toEqual([`git merge-tree --write-tree --name-only HEAD auto/a @ ${base}`])
  })

  it("previews a conflicting merge", async () => {
    const test = scripted({
      "git merge-tree --write-tree --name-only HEAD auto/a": {
        code: 1,
        stdout: `${"b".repeat(40)}\nsrc/a.ts\n`,
        stderr: "",
      },
    })

    expect(await ops(test.run).preview(candidate)).toEqual({
      clean: false,
      conflicts: ["src/a.ts"],
    })
  })

  it("fails loudly when merge-tree itself fails", async () => {
    const test = scripted({
      "git merge-tree --write-tree --name-only HEAD auto/a": {
        code: 128,
        stdout: "",
        stderr: "not a git repository",
      },
    })

    await expect(ops(test.run).preview(candidate)).rejects.toThrow("not a git repository")
  })

  it("rebases a conflict and aborts it in the task worktree", async () => {
    const test = scripted({
      "git rev-parse HEAD": { code: 0, stdout: "abc123\n", stderr: "" },
      "git rebase abc123": { code: 1, stdout: "", stderr: "conflict" },
      "git diff --name-only --diff-filter=U": {
        code: 0,
        stdout: "src/x.ts\nsrc/y.ts\n",
        stderr: "",
      },
    })

    expect(await ops(test.run).rebase(candidate)).toEqual({
      clean: false,
      conflicts: ["src/x.ts", "src/y.ts"],
    })
    expect(test.calls).toEqual([
      `git rev-parse HEAD @ ${base}`,
      `git rebase abc123 @ C:/wt/a`,
      `git diff --name-only --diff-filter=U @ C:/wt/a`,
      `git rebase --abort @ C:/wt/a`,
    ])
  })

  it("refuses to rebase without a worktree", async () => {
    const test = scripted()
    await expect(ops(test.run).rebase({ ...candidate, worktree: undefined })).rejects.toThrow(
      "no worktree for a",
    )
  })

  it("regenerates a lockfile and commits it", async () => {
    const test = scripted({
      "git diff --cached --quiet": { code: 1, stdout: "", stderr: "" },
    })

    await ops(test.run).regenerate(candidate)

    expect(test.calls).toEqual([
      `npm install --package-lock-only @ C:/wt/a`,
      `git add -- package-lock.json @ C:/wt/a`,
      `git diff --cached --quiet @ C:/wt/a`,
      `git commit -m chore: regenerate lockfile --no-verify @ C:/wt/a`,
    ])
  })

  it("does not commit an unchanged lockfile", async () => {
    const test = scripted()
    await ops(test.run).regenerate(candidate)
    expect(test.calls).not.toContain(
      `git commit -m chore: regenerate lockfile --no-verify @ C:/wt/a`,
    )
  })

  it("throws when the install fails", async () => {
    const test = scripted({
      "npm install --package-lock-only": { code: 1, stdout: "", stderr: "no network" },
    })

    await expect(ops(test.run).regenerate(candidate)).rejects.toThrow("lockfile install failed")
  })

  it("runs checks in order and keeps the output of a failure", async () => {
    const test = scripted({
      "npm test": { code: 1, stdout: "1 failed", stderr: "" },
    })

    const result = await ops(test.run, { verify: ["npm run typecheck", "npm test"] }).verify(
      candidate,
    )

    expect(result.ok).toBe(false)
    expect(result.output).toContain("$ npm run typecheck")
    expect(result.output).toContain("$ npm test")
    expect(result.output).toContain("1 failed")
    expect(test.calls).toEqual([`npm run typecheck @ C:/wt/a`, `npm test @ C:/wt/a`])
  })

  it("fast-forwards the base and surfaces a refusal", async () => {
    const test = scripted()
    await ops(test.run).integrate(candidate)
    expect(test.calls).toEqual([`git merge --ff-only auto/a @ ${base}`])

    const refused = scripted({
      "git merge --ff-only auto/a": { code: 1, stdout: "", stderr: "not possible" },
    })
    await expect(ops(refused.run).integrate(candidate)).rejects.toThrow("fast-forward failed")
  })
})

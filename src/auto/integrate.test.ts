import { describe, expect, it } from "vitest"
import type { CommandResult, CommandRunner } from "./git-merge"
import { type IntegrateContext, integrateTool, parseIntegrateInput } from "./integrate"

const context: IntegrateContext = {
  session: {
    get: async ({ sessionID }) => {
      if (sessionID === "caller") {
        return { id: "caller", agent: "auto-integrator", location: { directory: "C:/integration" } }
      }
      if (sessionID === "conductor") {
        return { id: "conductor", agent: "auto", location: { directory: "C:/integration" } }
      }
      if (sessionID === "other") {
        return { id: "other", agent: "build", location: { directory: "C:/other" } }
      }
      return undefined
    },
  },
}

function scripted(results: Record<string, CommandResult> = {}) {
  const calls: string[] = []
  const run: CommandRunner = async (command, _cwd) => {
    const key = command.join(" ")
    calls.push(key)
    return results[key] ?? { code: 0, stdout: "", stderr: "" }
  }
  return { run, calls }
}

function text(result: { content: ReadonlyArray<{ text: string }> }): unknown {
  return JSON.parse(result.content[0]?.text ?? "")
}

describe("integrate input", () => {
  it("keeps valid candidates and the checks", () => {
    expect(
      parseIntegrateInput({
        candidates: [
          { id: "a", branch: "auto/a", files: ["x"], worktree: "C:/wt/a" },
          { id: "b" },
          { branch: "auto/c" },
        ],
        verify: ["npm test"],
      }),
    ).toEqual({
      candidates: [{ id: "a", branch: "auto/a", files: ["x"], worktree: "C:/wt/a" }],
      verify: ["npm test"],
    })
  })

  it("requires at least one candidate", () => {
    expect(parseIntegrateInput({ candidates: [] })).toBeUndefined()
    expect(parseIntegrateInput({})).toBeUndefined()
    expect(parseIntegrateInput(null)).toBeUndefined()
  })
})

describe("integrate tool", () => {
  it("merges a candidate and reports the queue result", async () => {
    const test = scripted()
    const tool = integrateTool(context, { runner: test.run, verify: ["npm test"] })

    const result = await tool.execute(
      { candidates: [{ id: "a", branch: "auto/a", worktree: "C:/wt/a" }] },
      { sessionID: "caller" },
    )

    expect(text(result)).toMatchObject({ merged: ["a"], log: expect.any(Array) })
    expect(test.calls).toEqual([
      "git merge-tree --write-tree --name-only HEAD auto/a",
      "git rev-parse HEAD",
      "git rebase HEAD",
      "npm test",
      "git merge --ff-only auto/a",
    ])
  })

  it("accepts the conductor too", async () => {
    const test = scripted()
    const tool = integrateTool(context, { runner: test.run })

    const result = await tool.execute(
      { candidates: [{ id: "a", branch: "auto/a", worktree: "C:/wt/a" }] },
      { sessionID: "conductor" },
    )

    expect(text(result)).toMatchObject({ merged: ["a"] })
  })

  it("rejects another agent", async () => {
    const test = scripted()
    const tool = integrateTool(context, { runner: test.run })

    const result = await tool.execute(
      { candidates: [{ id: "a", branch: "auto/a" }] },
      { sessionID: "other" },
    )

    expect(text(result)).toEqual({
      status: "rejected",
      error: "only the Auto conductor or integrator may integrate",
    })
    expect(test.calls).toEqual([])
  })

  it("rejects a call without candidates", async () => {
    const tool = integrateTool(context, { runner: scripted().run })

    expect(text(await tool.execute({}, { sessionID: "caller" }))).toEqual({
      status: "rejected",
      error: "candidates are required",
    })
  })

  it("stops the queue on a conflict", async () => {
    const test = scripted({
      "git merge-tree --write-tree --name-only HEAD auto/a": {
        code: 1,
        stdout: `${"c".repeat(40)}\nsrc/x.ts\n`,
        stderr: "",
      },
      "git rebase HEAD": { code: 1, stdout: "", stderr: "conflict" },
      "git diff --name-only --diff-filter=U": { code: 0, stdout: "src/x.ts\n", stderr: "" },
    })
    const tool = integrateTool(context, { runner: test.run })

    const result = await tool.execute(
      { candidates: [{ id: "a", branch: "auto/a", worktree: "C:/wt/a" }] },
      { sessionID: "caller" },
    )

    expect(text(result)).toMatchObject({
      merged: [],
      failed: { id: "a", reason: "conflict", detail: "src/x.ts" },
    })
    expect(test.calls).not.toContain("git merge --ff-only auto/a")
  })
})

import { describe, expect, it } from "vitest"
import {
  type MergeCandidate,
  type MergeOps,
  orderForMerge,
  runMergeQueue,
  touchesLockfile,
} from "./merge"

const candidate = (id: string, files: string[] = []): MergeCandidate => ({
  id,
  branch: `auto/${id}`,
  files,
})

function harness(
  options: {
    preview?: (candidate: MergeCandidate) => { clean: boolean; conflicts: string[] }
    rebase?: (candidate: MergeCandidate) => { clean: boolean; conflicts: string[] }
    verify?: (candidate: MergeCandidate) => { ok: boolean; output: string }
    integrateFails?: boolean
  } = {},
) {
  const calls: string[] = []

  const ops: MergeOps = {
    preview: async (value) => {
      calls.push(`preview:${value.id}`)
      return options.preview?.(value) ?? { clean: true, conflicts: [] }
    },
    rebase: async (value) => {
      calls.push(`rebase:${value.id}`)
      return options.rebase?.(value) ?? { clean: true, conflicts: [] }
    },
    regenerate: async (value) => {
      calls.push(`regenerate:${value.id}`)
    },
    verify: async (value) => {
      calls.push(`verify:${value.id}`)
      return options.verify?.(value) ?? { ok: true, output: "" }
    },
    integrate: async (value) => {
      calls.push(`integrate:${value.id}`)
      if (options.integrateFails) throw new Error("base moved")
    },
  }

  return { ops, calls }
}

describe("merge ordering", () => {
  it("keeps tasks that share a file together in plan order", () => {
    const ordered = orderForMerge([
      candidate("a", ["src/x.ts"]),
      candidate("b", ["src/y.ts"]),
      candidate("c", ["src/x.ts"]),
      candidate("d", ["src/z.ts"]),
    ])

    expect(ordered.map((entry) => entry.id)).toEqual(["a", "c", "b", "d"])
  })

  it("chains overlapping groups transitively", () => {
    const ordered = orderForMerge([
      candidate("a", ["x"]),
      candidate("b", ["y"]),
      candidate("c", ["y", "z"]),
      candidate("d", ["z"]),
    ])

    expect(ordered.map((entry) => entry.id)).toEqual(["a", "b", "c", "d"])
  })

  it("keeps a single candidate unchanged", () => {
    expect(orderForMerge([candidate("a")]).map((entry) => entry.id)).toEqual(["a"])
  })

  it("detects a changed lockfile at any path", () => {
    expect(touchesLockfile(["package-lock.json"])).toBe(true)
    expect(touchesLockfile(["sub/dir/pnpm-lock.yaml"])).toBe(true)
    expect(touchesLockfile(["src/a.ts", "Cargo.lock"])).toBe(true)
    expect(touchesLockfile(["src/a.ts"])).toBe(false)
  })
})

describe("merge queue", () => {
  it("merges every clean candidate in order", async () => {
    const test = harness()

    const report = await runMergeQueue(test.ops, [candidate("a"), candidate("b")])

    expect(report.merged).toEqual(["a", "b"])
    expect(report.failed).toBeUndefined()
    expect(test.calls).toEqual([
      "preview:a",
      "rebase:a",
      "verify:a",
      "integrate:a",
      "preview:b",
      "rebase:b",
      "verify:b",
      "integrate:b",
    ])
  })

  it("rebases a conflicting candidate and merges it when clean", async () => {
    const test = harness({
      preview: (value) =>
        value.id === "a"
          ? { clean: false, conflicts: ["src/x.ts"] }
          : { clean: true, conflicts: [] },
    })

    const report = await runMergeQueue(test.ops, [candidate("a")])

    expect(report.merged).toEqual(["a"])
    expect(test.calls).toEqual(["preview:a", "rebase:a", "verify:a", "integrate:a"])
  })

  it("stops when the rebase still conflicts and never integrates", async () => {
    const test = harness({
      preview: () => ({ clean: false, conflicts: ["src/x.ts"] }),
      rebase: () => ({ clean: false, conflicts: ["src/x.ts"] }),
    })

    const report = await runMergeQueue(test.ops, [candidate("a"), candidate("b")])

    expect(report.merged).toEqual([])
    expect(report.failed).toEqual({ id: "a", reason: "conflict", detail: "src/x.ts" })
    expect(test.calls).toEqual(["preview:a", "rebase:a"])
  })

  it("regenerates a lockfile before verifying", async () => {
    const test = harness()

    await runMergeQueue(test.ops, [candidate("a", ["package-lock.json"])])

    expect(test.calls).toEqual(["preview:a", "rebase:a", "regenerate:a", "verify:a", "integrate:a"])
  })

  it("stops on a failed check without integrating", async () => {
    const test = harness({
      verify: (value) =>
        value.id === "b" ? { ok: false, output: "1 test failed" } : { ok: true, output: "" },
    })

    const report = await runMergeQueue(test.ops, [candidate("a"), candidate("b"), candidate("c")])

    expect(report.merged).toEqual(["a"])
    expect(report.failed).toEqual({ id: "b", reason: "verify", detail: "1 test failed" })
    expect(test.calls).not.toContain("integrate:b")
    expect(test.calls).not.toContain("preview:c")
  })

  it("reports an integration error and stops", async () => {
    const test = harness({ integrateFails: true })

    const report = await runMergeQueue(test.ops, [candidate("a"), candidate("b")])

    expect(report.merged).toEqual([])
    expect(report.failed).toEqual({ id: "a", reason: "error", detail: "base moved" })
    expect(test.calls).not.toContain("preview:b")
  })

  it("logs each decision for the report", async () => {
    const test = harness()

    const report = await runMergeQueue(test.ops, [candidate("a", ["package-lock.json"])])

    expect(report.log).toEqual([
      "candidate a (auto/a)",
      "  lockfile touched: regenerating",
      "  merged",
    ])
  })
})

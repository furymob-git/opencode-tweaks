import { describe, expect, it } from "vitest"
import { decideSync, nextState } from "./sync"

const state = nextState(10, 10)

describe("decideSync", () => {
  it("imports a file when the conversation is not on this PC", () => {
    expect(decideSync({ state: undefined, fileUpdatedAt: 10, localUpdatedAt: undefined })).toBe(
      "import",
    )
  })

  it("sees matching timestamps as synced, even without a stored state", () => {
    expect(decideSync({ state: undefined, fileUpdatedAt: 10, localUpdatedAt: 10 })).toBe("in-sync")
  })

  it("asks before the first sync when both sides differ", () => {
    expect(decideSync({ state: undefined, fileUpdatedAt: 12, localUpdatedAt: 10 })).toBe("conflict")
  })

  it("pulls a file that moved forward while the conversation stayed still", () => {
    expect(decideSync({ state, fileUpdatedAt: 12, localUpdatedAt: 10 })).toBe("pull")
  })

  it("pushes a conversation that moved forward while the file stayed still", () => {
    expect(decideSync({ state, fileUpdatedAt: 10, localUpdatedAt: 12 })).toBe("push")
  })

  it("treats two forward moves as a conflict", () => {
    expect(decideSync({ state, fileUpdatedAt: 12, localUpdatedAt: 13 })).toBe("conflict")
  })

  it("does not pull a file that moved backwards", () => {
    expect(decideSync({ state, fileUpdatedAt: 8, localUpdatedAt: 10 })).toBe("stale-file")
  })

  it("does not push a conversation whose timestamp moved backwards", () => {
    expect(decideSync({ state, fileUpdatedAt: 10, localUpdatedAt: 8 })).toBe("stale-local")
  })

  it("accepts both sides converging on the same timestamp", () => {
    expect(decideSync({ state, fileUpdatedAt: 12, localUpdatedAt: 12 })).toBe("in-sync")
  })

  it("treats an inconsistent stored state as a conflict", () => {
    expect(decideSync({ state: nextState(11, 9), fileUpdatedAt: 10, localUpdatedAt: 10 })).toBe(
      "in-sync",
    )
    expect(decideSync({ state: nextState(11, 9), fileUpdatedAt: 10, localUpdatedAt: 12 })).toBe(
      "conflict",
    )
  })
})

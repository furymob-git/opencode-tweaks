import { describe, expect, it } from "vitest"
import { createFeedbackGate, PROGRESS_INSTRUCTION } from "./feedback"

describe("progress feedback gate", () => {
  it("stays silent until the estimate is enabled", () => {
    const gate = createFeedbackGate()

    expect(gate.instruction("ses_one")).toBeUndefined()
    gate.configure(true, "ses_one")
    expect(gate.instruction("ses_one")).toBe(PROGRESS_INSTRUCTION)
    gate.configure(false)
    expect(gate.instruction("ses_one")).toBeUndefined()
  })

  it("only speaks for the active session", () => {
    const gate = createFeedbackGate()
    gate.configure(true, "ses_one")

    expect(gate.instruction("ses_two")).toBeUndefined()
    gate.configure(true, "ses_two")
    expect(gate.instruction("ses_one")).toBeUndefined()
    expect(gate.instruction("ses_two")).toBe(PROGRESS_INSTRUCTION)
  })

  it("refuses to enable without a session", () => {
    const gate = createFeedbackGate()
    gate.configure(true)

    expect(gate.instruction("ses_one")).toBeUndefined()
  })
})

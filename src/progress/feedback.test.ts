import { describe, expect, it } from "vitest"
import {
  createFeedbackGate,
  PROGRESS_INSTRUCTION,
  PROGRESS_TOOL_INSTRUCTION,
  PROGRESS_TOOL_REMINDER,
} from "./feedback"

describe("progress feedback gate", () => {
  it("keeps the marker short, invisible, and inside the reply", () => {
    expect(PROGRESS_INSTRUCTION).toContain('[\u200B](\u200B "N")')
    expect(PROGRESS_INSTRUCTION).toMatch(/visible reply/)
    expect(PROGRESS_INSTRUCTION).toMatch(/renders as nothing/)
    expect(PROGRESS_INSTRUCTION).toMatch(/next line/)
    expect(PROGRESS_INSTRUCTION).toMatch(/never the link alone/i)
    expect(PROGRESS_INSTRUCTION).toMatch(/0-99/)
    expect(PROGRESS_INSTRUCTION).not.toMatch(/reasoning/i)
    expect(PROGRESS_INSTRUCTION).not.toMatch(/%\s*N/)
    expect(PROGRESS_INSTRUCTION.length).toBeLessThan(220)
  })

  it("adds a status line before tools without asking for reasoning", () => {
    expect(PROGRESS_TOOL_INSTRUCTION).toContain('[\u200B](\u200B "N")')
    expect(PROGRESS_TOOL_INSTRUCTION).toMatch(/Every assistant message that calls a tool/)
    expect(PROGRESS_TOOL_INSTRUCTION).toMatch(/start its visible text/)
    expect(PROGRESS_TOOL_INSTRUCTION).toMatch(/same link/)
    expect(PROGRESS_TOOL_INSTRUCTION).toMatch(/Never call a tool without it/)
    expect(PROGRESS_TOOL_INSTRUCTION).not.toMatch(/reasoning/i)
    expect(PROGRESS_TOOL_INSTRUCTION.length).toBeLessThan(430)
  })

  it("keeps the tool reminder short and tied to the system rule", () => {
    expect(PROGRESS_TOOL_REMINDER).toMatch(/hidden progress link/)
    expect(PROGRESS_TOOL_REMINDER).toMatch(/visible text/)
    expect(PROGRESS_TOOL_REMINDER).toMatch(/short status/)
    expect(PROGRESS_TOOL_REMINDER.length).toBeLessThan(140)
  })

  it("stays silent until the estimate is enabled", () => {
    const gate = createFeedbackGate()

    expect(gate.instruction("ses_one")).toBeUndefined()
    gate.configure(true, "ses_one")
    expect(gate.instruction("ses_one")).toBe(PROGRESS_INSTRUCTION)
    gate.configure(false)
    expect(gate.instruction("ses_one")).toBeUndefined()
  })

  it("follows the selected update mode", () => {
    const gate = createFeedbackGate()

    gate.configure(true, "ses_one", "tools")
    expect(gate.instruction("ses_one")).toBe(PROGRESS_TOOL_INSTRUCTION)
    expect(gate.toolMode()).toBe(true)

    gate.configure(true, "ses_one", "replies")
    expect(gate.instruction("ses_one")).toBe(PROGRESS_INSTRUCTION)
    expect(gate.toolMode()).toBe(false)

    gate.configure(true, "ses_one")
    expect(gate.instruction("ses_one")).toBe(PROGRESS_INSTRUCTION)
  })

  it("keeps one gate per configured session", () => {
    const gate = createFeedbackGate()
    gate.configure(true, "ses_one")

    expect(gate.instruction("ses_two")).toBeUndefined()
    gate.configure(true, "ses_two")
    expect(gate.instruction("ses_one")).toBe(PROGRESS_INSTRUCTION)
    expect(gate.instruction("ses_two")).toBe(PROGRESS_INSTRUCTION)

    gate.configure(false, "ses_one")
    expect(gate.instruction("ses_one")).toBeUndefined()
    expect(gate.instruction("ses_two")).toBe(PROGRESS_INSTRUCTION)
  })

  it("refuses to enable without a session", () => {
    const gate = createFeedbackGate()
    gate.configure(true)

    expect(gate.instruction("ses_one")).toBeUndefined()
  })
})

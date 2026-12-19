import { afterEach, describe, expect, it, vi } from "vitest"
import { findModelLine, modelLinePrefixes, startModelNote } from "./model-note"

const ITALIC = 4

class Span {
  children: (string | Span)[] = []
  attributes: number
  constructor(text: string, attributes = 0) {
    this.children.push(text)
    this.attributes = attributes
  }
  add(text: string) {
    this.children.push(text)
    return this.children.length - 1
  }
}

class Line {
  readonly children: Span[]
  readonly plainText: string
  constructor(parts: Array<[string, number?]>) {
    this.children = parts.map(([text, attributes]) => new Span(text, attributes ?? 0))
    this.plainText = parts.map(([text]) => text).join("")
  }
  getTextChildren() {
    return this.children
  }
  insertBefore() {
    return -1
  }
  remove() {}
}

function rootOf(...lines: Line[]) {
  return { getChildren: () => lines }
}

describe("model note", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("finds the composer line and skips message footers", () => {
    const footer = new Line([["Auto", 2], [" · SubQ Savant · 12s · 45 tok/s"]])
    const composer = new Line([
      ["Auto", 2],
      [" · "],
      ["SubQ Savant", 0],
      [" OpenCode Go"],
      [" · "],
      ["max", 0],
    ])

    const found = findModelLine(rootOf(footer, composer), ["Auto · SubQ Savant"])

    expect(found?.text).toBe(composer)
    // Everything after the agent name is marked, separators included.
    expect(found?.body).toHaveLength(5)
  })

  it("finds nothing without a prefix or a matching line", () => {
    const composer = new Line([["Auto", 2], [" · SubQ"]])

    expect(findModelLine(rootOf(composer), [])).toBeUndefined()
    expect(findModelLine(rootOf(composer), ["Build · "])).toBeUndefined()
  })

  it("marks only the routed conductor model of the active session", () => {
    const model = { providerID: "p", id: "m" }
    const base = {
      route: () => ({ type: "session", sessionID: "s1" }),
      session: () => ({ agent: "auto", model }),
      agents: () => [{ id: "auto", name: "Auto", model }],
      models: () => [{ providerID: "p", modelID: "m", name: "Big Model" }],
    }

    expect(modelLinePrefixes(base)).toEqual(["Auto · Big Model", "Auto · "])
    expect(
      modelLinePrefixes({
        ...base,
        session: () => ({ agent: "auto", model: { providerID: "p", id: "other" } }),
      }),
    ).toEqual([])
    expect(modelLinePrefixes({ ...base, session: () => ({ agent: "build", model }) })).toEqual([])
    expect(modelLinePrefixes({ ...base, route: () => ({ type: "home" }) })).toEqual([])
  })

  it("sets the italic bit and restores the exact attributes", () => {
    const line = new Line([["Auto", 2], [" · Model"], [" Provider"]])
    const note = startModelNote({ renderer: { root: rootOf(line) } }, { italic: ITALIC })

    note.show(["Auto · Model"])
    expect(line.children.map((span) => span.attributes)).toEqual([2, ITALIC, ITALIC])

    note.show([])
    expect(line.children.map((span) => span.attributes)).toEqual([2, 0, 0])
    note.dispose()
  })

  it("follows a rebuilt line and restores the old spans", () => {
    vi.useFakeTimers()
    const first = new Line([["Auto", 2], [" · Model"]])
    const root = { getChildren: () => [first] }
    const note = startModelNote({ renderer: { root } }, { italic: ITALIC })

    note.show(["Auto · Model"])
    const oldSpan = first.children[1] as Span
    expect(oldSpan.attributes).toBe(ITALIC)

    const rebuilt = new Line([["Auto", 2], [" · Model"]])
    root.getChildren = () => [rebuilt]
    vi.advanceTimersByTime(500)

    expect(oldSpan.attributes).toBe(0)
    expect(rebuilt.children[1]?.attributes).toBe(ITALIC)
    note.dispose()
  })
})

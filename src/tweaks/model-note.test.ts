import { afterEach, describe, expect, it, vi } from "vitest"
import { composerAgent, findModelTargets, modelNames, startModelNote } from "./model-note"

const ITALIC = 4
const LABELS = ["auto", "build"]

class FakeText {
  readonly plainText: string
  attributes: number
  fg?: { r: number; g: number; b: number; a: number }
  parent?: FakeBox
  readonly children: string[]

  constructor(text: string, attributes = 0) {
    this.plainText = text
    this.attributes = attributes
    this.children = [text]
  }
  getTextChildren() {
    return this.children
  }
  insertBefore() {
    return -1
  }
  remove() {}
}

class FakeBox {
  readonly children: unknown[] = []
  parent?: FakeBox

  add(...children: unknown[]): this {
    for (const child of children) {
      if (child instanceof FakeBox || child instanceof FakeText) child.parent = this
      this.children.push(child)
    }
    return this
  }
  getChildren() {
    return this.children
  }
}

function composer() {
  const root = new FakeBox()
  const model = new FakeBox().add(
    new FakeText("·"),
    new FakeText("DeepSeek V4.1 Flash"),
    new FakeText("OpenCode Go"),
    new FakeText("·"),
    new FakeText("max"),
  )
  root.add(new FakeText("Auto"), model)
  return { root, model }
}

describe("model note", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("finds the model, provider and variant texts in the composer row", () => {
    const { root } = composer()

    const found = findModelTargets(
      root,
      { model: "DeepSeek V4.1 Flash", provider: "OpenCode Go", variant: "max" },
      LABELS,
    )

    expect(found?.model.plainText).toBe("DeepSeek V4.1 Flash")
    expect(found?.provider?.plainText).toBe("OpenCode Go")
    expect(found?.variant?.plainText).toBe("max")
  })

  it("accepts a truncated model name", () => {
    const root = new FakeBox().add(
      new FakeText("Auto"),
      new FakeBox().add(new FakeText("DeepSeek V4.1 F…"), new FakeText("OpenCode Go")),
    )

    expect(
      findModelTargets(
        root,
        { model: "DeepSeek V4.1 Flash 1214 Free", provider: "OpenCode Go" },
        LABELS,
      )?.provider?.plainText,
    ).toBe("OpenCode Go")
  })

  it("ignores transcript lines and model pickers", () => {
    const transcript = new FakeBox().add(
      new FakeText("Auto · DeepSeek V4.1 Flash · 12s · 45 tok/s"),
    )
    expect(findModelTargets(transcript, { model: "DeepSeek V4.1 Flash" }, LABELS)).toBeUndefined()

    const picker = new FakeBox().add(
      new FakeText("Models"),
      new FakeBox().add(
        new FakeBox().add(new FakeText("DeepSeek V4.1 Flash"), new FakeText("OpenCode Go")),
      ),
    )
    expect(
      findModelTargets(picker, { model: "DeepSeek V4.1 Flash", provider: "OpenCode Go" }, LABELS),
    ).toBeUndefined()
  })

  it("does not mark the line when the composer is on another agent", () => {
    const root = new FakeBox().add(
      new FakeText("Build"),
      new FakeBox().add(new FakeText("DeepSeek V4.1 Flash"), new FakeText("OpenCode Go")),
    )

    expect(
      findModelTargets(root, { model: "DeepSeek V4.1 Flash", provider: "OpenCode Go" }, [
        "auto",
        "Auto",
      ]),
    ).toBeUndefined()
  })

  it("reads the agent the composer is actually on", () => {
    const agents = [
      { id: "auto", name: "Auto" },
      { id: "build", name: "Build" },
    ]
    const { root } = composer()
    expect(composerAgent(root, agents)).toBe("auto")

    const build = new FakeBox().add(
      new FakeText("Build"),
      new FakeBox().add(new FakeText("DeepSeek V4.1 Flash"), new FakeText("OpenCode Go")),
    )
    expect(composerAgent(build, agents)).toBe("build")
    expect(composerAgent(new FakeBox(), agents)).toBeUndefined()
  })

  it("names only the routed model of the composer's live selection", () => {
    const base = {
      model: () => ({ providerID: "p", modelID: "m", variant: "max" }),
      agents: () => [{ id: "auto", model: { providerID: "p", id: "m" } }],
      models: () => [{ providerID: "p", id: "m", name: "Big Model" }],
      providers: () => [{ id: "p", name: "Provider" }],
    }

    expect(modelNames(base)).toEqual({
      model: "Big Model",
      provider: "Provider",
      variant: "max",
    })
    expect(
      modelNames({ ...base, model: () => ({ providerID: "p", modelID: "other" }) }),
    ).toBeUndefined()
    expect(modelNames({ ...base, model: () => undefined })).toBeUndefined()
    expect(modelNames({ ...base, agents: () => [{ id: "auto" }] })).toBeUndefined()
  })

  it("sets the italic bit and restores the exact attributes", () => {
    const { root, model } = composer()
    const note = startModelNote({ renderer: { root } }, { italic: ITALIC })
    const names = { model: "DeepSeek V4.1 Flash", provider: "OpenCode Go", variant: "max" }

    note.show(names, LABELS)
    expect(model.children.map((child) => (child as FakeText).attributes)).toEqual([
      0,
      ITALIC,
      ITALIC,
      0,
      ITALIC,
    ])

    note.show(undefined)
    expect(model.children.map((child) => (child as FakeText).attributes)).toEqual([0, 0, 0, 0, 0])
    note.dispose()
  })

  it("dims the colors without compounding and restores them", () => {
    const { root, model } = composer()
    const text = model.children[1] as FakeText
    text.fg = { r: 1, g: 0.5, b: 0.25, a: 1 }
    const names = { model: "DeepSeek V4.1 Flash", provider: "OpenCode Go", variant: "max" }
    const note = startModelNote(
      { renderer: { root } },
      {
        italic: ITALIC,
        darken: (color, factor) => ({
          r: color.r * factor,
          g: color.g * factor,
          b: color.b * factor,
          a: color.a,
        }),
      },
    )

    note.show(names, LABELS)
    expect(text.fg?.r).toBeCloseTo(0.65)

    // A second pass sees its own color and leaves it alone.
    note.show(names, LABELS)
    expect(text.fg?.r).toBeCloseTo(0.65)

    note.show(undefined)
    expect(text.fg).toEqual({ r: 1, g: 0.5, b: 0.25, a: 1 })
    note.dispose()
  })

  it("follows a rebuilt line and restores the old nodes", () => {
    vi.useFakeTimers()
    const { root, model } = composer()
    const note = startModelNote({ renderer: { root } }, { italic: ITALIC })
    note.show({ model: "DeepSeek V4.1 Flash", provider: "OpenCode Go" }, LABELS)

    const old = model.children[1] as FakeText
    expect(old.attributes).toBe(ITALIC)

    const rebuilt = new FakeBox().add(
      new FakeText("DeepSeek V4.1 Flash"),
      new FakeText("OpenCode Go"),
    )
    root.children.splice(1, 1, rebuilt)
    rebuilt.parent = root
    vi.advanceTimersByTime(500)

    expect(old.attributes).toBe(0)
    expect((rebuilt.children[0] as FakeText).attributes).toBe(ITALIC)
    note.dispose()
  })
})

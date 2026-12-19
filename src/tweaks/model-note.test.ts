import { afterEach, describe, expect, it, vi } from "vitest"
import { findModelTargets, modelNames, startModelNote } from "./model-note"

const ITALIC = 4

class FakeText {
  readonly plainText: string
  attributes: number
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

  it("finds the model, provider and variant texts next to the agent label", () => {
    const { root } = composer()

    const found = findModelTargets(root, {
      agent: "auto",
      model: "DeepSeek V4.1 Flash",
      provider: "OpenCode Go",
      variant: "max",
    })

    expect(found?.model.plainText).toBe("DeepSeek V4.1 Flash")
    expect(found?.provider?.plainText).toBe("OpenCode Go")
    expect(found?.variant?.plainText).toBe("max")
  })

  it("accepts a truncated model name", () => {
    const root = new FakeBox().add(
      new FakeText("Auto"),
      new FakeBox().add(new FakeText("DeepSeek V4.1 F…"), new FakeText("OpenCode Go")),
    )

    const found = findModelTargets(root, {
      agent: "Auto",
      model: "DeepSeek V4.1 Flash 1214 Free",
      provider: "OpenCode Go",
    })

    expect(found?.model.plainText).toBe("DeepSeek V4.1 F…")
    expect(found?.provider?.plainText).toBe("OpenCode Go")
  })

  it("ignores transcript lines and model pickers", () => {
    const transcript = new FakeBox().add(
      new FakeText("Auto · DeepSeek V4.1 Flash · 12s · 45 tok/s"),
    )
    expect(
      findModelTargets(transcript, { agent: "Auto", model: "DeepSeek V4.1 Flash" }),
    ).toBeUndefined()

    const picker = new FakeBox().add(
      new FakeBox().add(new FakeText("DeepSeek V4.1 Flash"), new FakeText("OpenCode Go")),
    )
    expect(
      findModelTargets(picker, { agent: "Auto", model: "DeepSeek V4.1 Flash" }),
    ).toBeUndefined()
  })

  it("names only the routed conductor model of the active session", () => {
    const model = { providerID: "p", id: "m", variant: "max" }
    const base = {
      route: () => ({ type: "session", sessionID: "s1" }),
      session: () => ({ agent: "auto", model }),
      agents: () => [{ id: "auto", name: "Auto", model }],
      models: () => [{ providerID: "p", id: "m", name: "Big Model" }],
      providers: () => [{ id: "p", name: "Provider" }],
    }

    expect(modelNames(base)).toEqual({
      agent: "Auto",
      model: "Big Model",
      provider: "Provider",
      variant: "max",
    })
    expect(
      modelNames({
        ...base,
        session: () => ({ agent: "auto", model: { providerID: "p", id: "other" } }),
      }),
    ).toBeUndefined()
    expect(modelNames({ ...base, session: () => ({ agent: "build", model }) })).toBeUndefined()
    expect(modelNames({ ...base, route: () => ({ type: "home" }) })).toBeUndefined()
  })

  it("sets the italic bit and restores the exact attributes", () => {
    const { root, model } = composer()
    const note = startModelNote({ renderer: { root } }, { italic: ITALIC })

    note.show({
      agent: "Auto",
      model: "DeepSeek V4.1 Flash",
      provider: "OpenCode Go",
      variant: "max",
    })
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

  it("follows a rebuilt line and restores the old nodes", () => {
    vi.useFakeTimers()
    const { root, model } = composer()
    const note = startModelNote({ renderer: { root } }, { italic: ITALIC })
    note.show({ agent: "Auto", model: "DeepSeek V4.1 Flash", provider: "OpenCode Go" })

    const old = model.children[1] as FakeText
    expect(old.attributes).toBe(ITALIC)

    const rebuilt = new FakeBox().add(
      new FakeText("DeepSeek V4.1 Flash"),
      new FakeText("OpenCode Go"),
    )
    root.children.splice(1, 1, rebuilt)
    vi.advanceTimersByTime(500)

    expect(old.attributes).toBe(0)
    expect((rebuilt.children[0] as FakeText).attributes).toBe(ITALIC)
    note.dispose()
  })
})

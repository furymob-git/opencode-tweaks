import { describe, expect, it } from "vitest"
import { modelSpeeds, type SpeedMessage } from "./auto-sync"

function message(overrides: Partial<SpeedMessage> = {}): SpeedMessage {
  return {
    type: "assistant",
    model: { providerID: "p", id: "m" },
    tokens: { output: 40, reasoning: 0 },
    time: { created: 0, completed: 2000 },
    ...overrides,
  }
}

describe("model speed", () => {
  it("sums tokens and time per model into tokens per second", () => {
    const speeds = modelSpeeds([
      message(),
      message({ tokens: { output: 50, reasoning: 10 }, time: { created: 2000, completed: 4000 } }),
      message({
        model: { providerID: "q", id: "n" },
        tokens: { output: 10 },
        time: { created: 0, completed: 1000 },
      }),
    ])

    expect(speeds).toEqual({ "p/m": 25, "q/n": 10 })
  })

  it("skips messages that are not a finished, timed generation", () => {
    const speeds = modelSpeeds([
      message({ type: "user" }),
      message({ time: { created: 0 } }),
      message({ time: { created: 100, completed: 100 } }),
      message({ tokens: { output: 0, reasoning: 0 } }),
      message({ tokens: { output: 5 }, time: { created: 0, completed: 500 } }),
    ])

    expect(speeds).toEqual({})
  })

  it("ignores messages without a model", () => {
    expect(modelSpeeds([message({ model: undefined })])).toEqual({})
  })

  it("drops a step that spans a suspend instead of counting hours", () => {
    const overnight = 18 * 60 * 60 * 1000
    expect(modelSpeeds([message({ time: { created: 0, completed: overnight } })])).toEqual({})

    const speeds = modelSpeeds([
      message({ tokens: { output: 50 }, time: { created: 0, completed: 1000 } }),
      message({ tokens: { output: 100 }, time: { created: 1000, completed: 3000 } }),
      message({ tokens: { output: 10 }, time: { created: 3000, completed: 3000 + overnight } }),
    ])
    expect(speeds).toEqual({ "p/m": 50 })
  })

  it("keeps the median so one slow step cannot drag the estimate", () => {
    const speeds = modelSpeeds([
      message({ tokens: { output: 100 }, time: { created: 0, completed: 1000 } }),
      message({ tokens: { output: 100 }, time: { created: 1000, completed: 2000 } }),
      message({ tokens: { output: 10 }, time: { created: 2000, completed: 22_000 } }),
    ])
    expect(speeds).toEqual({ "p/m": 100 })
  })
})

import { describe, expect, it } from "vitest"
import {
  createResolver,
  type IdentityModel,
  nameTokens,
  normalizeName,
  similarity,
} from "./identity"

const catalog: IdentityModel[] = [
  { ref: "openai/gpt-6.3-astra", name: "GPT-6.3 Astra" },
  { ref: "openai/gpt-6.3-astra-mini", name: "GPT-6.3 Astra Mini" },
  { ref: "anthropic/claude-opus-4.5", name: "Claude Opus 4.5", family: "claude-opus-4-5" },
  { ref: "qwen/qwen3.6-27b", name: "Qwen3.6 27B" },
  { ref: "qwen/qwen3.6-32b", name: "Qwen3.6 32B" },
]

describe("model name identity", () => {
  it("strips dates, org punctuation and effort variants", () => {
    expect(normalizeName("o1-2024-12-17 (high)")).toBe("o1")
    expect(normalizeName("Claude Opus 4.5 (High, 32K, 20251101)")).toBe("claude opus 4 5")
    expect(normalizeName("Qwen3 (32B)")).toBe("qwen3 32b")
    expect(normalizeName("https://huggingface.co/agentica-org/DeepSWE-Preview")).toBe("deep swe")
    expect(normalizeName("openai/GPT-6.3_Astra:free")).toBe("openai gpt 6 3 astra")
  })

  it("drops a leading v on version numbers on both sides", () => {
    expect(nameTokens("DeepSeek-V4-Flash")).toEqual(nameTokens("DeepSeek V4 Flash"))
  })

  it("ignores configuration in parentheses and release stamps", () => {
    expect(normalizeName("Gemma 2 9B IT (2024)")).toBe("gemma 2 9b it")
    expect(normalizeName("Qwen3 32B (2508)")).toBe("qwen3 32b")
    expect(normalizeName("Kimi K2 (Thinking, turbo)")).toBe("kimi k2")
  })

  it("never matches a one-word query fuzzily", () => {
    const resolve = createResolver([{ ref: "a/g4", name: "Gemini 4 Argon" }])
    expect(resolve("Gemini Exp 1206")).toBeUndefined()
    // An exact catalog name still matches exactly.
    expect(createResolver([{ ref: "a/g", name: "Gemini" }])("Gemini")?.ref).toBe("a/g")
  })

  it("scores containment high and a size mismatch low", () => {
    expect(
      similarity(nameTokens("GPT-6.3 Astra"), nameTokens("GPT-6.3 Astra (Max)")),
    ).toBeGreaterThan(0.78)
    expect(similarity(nameTokens("Qwen3.6 27B"), nameTokens("Qwen3.6 32B"))).toBeLessThan(0.78)
    expect(similarity(nameTokens("Llama 4 70B"), nameTokens("Llama 4"))).toBeGreaterThan(0.5)
  })

  it("resolves a variant name to its base model", () => {
    const resolve = createResolver(catalog)
    expect(resolve("Claude Opus 4.5 (High, 32K, 20251101)")?.ref).toBe("anthropic/claude-opus-4.5")
    expect(resolve("GPT-6.3 Astra (Max)")?.ref).toBe("openai/gpt-6.3-astra")
    expect(resolve("gpt-6.3-astra-mini")?.ref).toBe("openai/gpt-6.3-astra-mini")
  })

  it("keeps distinct parameter sizes apart", () => {
    const resolve = createResolver(catalog)
    expect(resolve("Qwen3.6 32B")?.ref).toBe("qwen/qwen3.6-32b")
    expect(resolve("Qwen3.6 27B")?.ref).toBe("qwen/qwen3.6-27b")
    expect(resolve("Qwen3.6 8B")).toBeUndefined()
  })

  it("refuses an ambiguous name instead of guessing", () => {
    const twins: IdentityModel[] = [
      { ref: "a/mystery", name: "Mystery Model One" },
      { ref: "b/mystery", name: "Mystery Model Two" },
    ]
    expect(createResolver(twins)("Mystery Model")).toBeUndefined()
  })

  it("returns nothing below the threshold", () => {
    expect(createResolver(catalog)("Completely Different Model")).toBeUndefined()
  })

  it("prefers the base name over its extended variant on a tie", () => {
    const variants: IdentityModel[] = [
      { ref: "a/opus", name: "Claude Opus 4.5" },
      { ref: "a/opus-long", name: "Claude Opus 4.5 1M Context" },
    ]
    expect(createResolver(variants)("Claude Opus 4.5 (High, 32K, 20251101)")?.ref).toBe("a/opus")
  })

  it("fans one logical model out to every provider copy", () => {
    const copies: IdentityModel[] = [
      { ref: "a/gpt", name: "GPT-6.3 Astra" },
      { ref: "b/gpt", name: "GPT-6.3 Astra" },
      { ref: "c/other", name: "Other Model" },
    ]
    const resolve = createResolver(copies)

    expect(resolve.all("GPT-6.3 Astra (Max)").map((match) => match.ref)).toEqual(["a/gpt", "b/gpt"])
    expect(resolve("GPT-6.3 Astra")?.ref).toBe("a/gpt")
  })
})

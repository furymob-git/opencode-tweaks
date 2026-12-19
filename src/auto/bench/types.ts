/** The competencies Auto can route on. One benchmark feeds one or more. */
export type Skill =
  | "coding"
  | "math"
  | "reasoning"
  | "agentic"
  | "tools"
  | "instruction"
  | "knowledge"
  | "preference"

export const SKILLS: readonly Skill[] = [
  "coding",
  "math",
  "reasoning",
  "agentic",
  "tools",
  "instruction",
  "knowledge",
  "preference",
]

/** Where a score came from. Local calibration is a source like any other. */
export type BenchSourceId =
  | "lmarena"
  | "swe-bench"
  | "aider"
  | "tracker"
  | "livebench"
  | "ultrabench"
  | "calibration"

/**
 * How much a source's numbers can be trusted: an independent evaluation
 * beats a vendor's own leaderboard, which beats a self-reported figure.
 */
export type SourceKind = "independent" | "official" | "self-reported"

/** One normalized observation about one system on one benchmark. */
export interface BenchScore {
  /** The model name exactly as the source wrote it. */
  readonly system: string
  /** A stable benchmark ID such as `swe-bench/verified`. */
  readonly benchmark: string
  readonly skill: Skill
  readonly value: number
  readonly scale: "percent" | "elo" | "index"
  readonly source: BenchSourceId
  readonly kind: SourceKind
  /** Relative trust inside the source, 0..1. */
  readonly weight?: number
  /** ISO date of the measurement, when the source knows it. */
  readonly date?: string
  readonly conditions?: Readonly<Record<string, string | number | boolean>>
}

/** A model's aggregated skill estimate, with how much evidence backs it. */
export interface SkillProfile {
  /** 0..1 after percentile normalization, shrinkage included. */
  readonly value: number
  /** 0..1: rises with the number and quality of independent observations. */
  readonly confidence: number
  /** Human-readable evidence, one entry per contributing benchmark. */
  readonly evidence: readonly string[]
}

/** Everything the router knows about one catalog model. */
export interface ModelProfile {
  /** Catalog reference, `provider/model`. */
  readonly model: string
  readonly name: string
  readonly skills: Partial<Record<Skill, SkillProfile>>
  /** 0..1 weighted mean of the skill values that exist. */
  readonly overall: number
  readonly confidence: number
  readonly sources: readonly BenchSourceId[]
}

/** One source's outcome in a refresh. */
export interface SourceReport {
  readonly id: BenchSourceId
  readonly title: string
  readonly ok: boolean
  readonly models: number
  readonly scores: number
  readonly error?: string
  readonly fetchedAt?: number
}

/** A skill's best resolved models, for the report and the dialog. */
export interface SkillLeaders {
  readonly skill: Skill
  readonly models: readonly string[]
}

/** What a refresh produced, safe to send over RPC. */
export interface BenchReport {
  readonly generatedAt: number
  readonly sources: readonly SourceReport[]
  readonly models: number
  readonly profiles: number
  readonly coverage: number
  readonly leaders: readonly SkillLeaders[]
}

/** An empty report, used before the first aggregate. */
export function emptyReport(): BenchReport {
  return {
    generatedAt: 0,
    sources: [],
    models: 0,
    profiles: 0,
    coverage: 0,
    leaders: [],
  }
}

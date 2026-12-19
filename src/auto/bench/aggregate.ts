import { createResolver, type IdentityMatch, type IdentityModel, type Resolver } from "./identity"
import {
  type BenchScore,
  type BenchSourceId,
  type ModelProfile,
  SKILLS,
  type Skill,
  type SkillProfile,
  type SourceKind,
} from "./types"

/** Trust per source, before the kind and the benchmark specifics. */
const SOURCE_WEIGHT: Readonly<Record<BenchSourceId, number>> = {
  lmarena: 1,
  "swe-bench": 0.9,
  aider: 0.8,
  tracker: 0.9,
  livebench: 0.8,
  ultrabench: 0.9,
  calibration: 1.2,
}

const KIND_WEIGHT: Readonly<Record<SourceKind, number>> = {
  independent: 1,
  official: 0.85,
  "self-reported": 0.4,
}

/** How much each skill counts in a model's overall score. */
const OVERALL_WEIGHT: Readonly<Record<Skill, number>> = {
  coding: 1,
  math: 0.8,
  reasoning: 1,
  agentic: 1,
  tools: 0.8,
  instruction: 0.8,
  knowledge: 0.6,
  preference: 0.5,
}

/** A benchmark needs this many of our models before percentiles are honest. */
const MIN_GROUP = 4
/** Evidence weight at which a skill is fully trusted. */
const FULL_CONFIDENCE = 4
/** Pull toward neutral when evidence is thin. */
const PRIOR_STRENGTH = 2.5

const DAY = 86_400_000

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function recency(date: string | undefined, now: number): number {
  if (!date) return 0.7
  const at = Date.parse(date)
  if (!Number.isFinite(at)) return 0.7
  const age = Math.max(0, now - at) / DAY
  return Math.max(0.35, Math.exp(-age / 540))
}

/** Absolute fallback when a benchmark covers too few of our models. */
function absolute(score: BenchScore): number {
  switch (score.scale) {
    case "percent":
      return clamp01(score.value / 100)
    case "elo":
      return clamp01((score.value - 900) / 600)
    default:
      return clamp01(score.value / 100)
  }
}

interface Observation {
  readonly value: number
  readonly weight: number
  readonly evidence: string
  readonly source: BenchSourceId
}

/**
 * Turns raw source scores into per-model skill profiles.
 *
 * Each benchmark is normalized inside the snapshot, then averaged per model
 * and skill with source trust, conditions and recency as weights. Thin
 * evidence is shrunk toward neutral instead of being trusted at face value,
 * and a name the resolver cannot place is dropped, never guessed.
 */
export function aggregateScores(
  scores: readonly BenchScore[],
  catalog: readonly IdentityModel[],
  options: { readonly now?: number; readonly resolver?: Resolver } = {},
): {
  profiles: ModelProfile[]
  resolved: number
  unresolved: number
} {
  const now = options.now ?? Date.now()
  const resolve = options.resolver ?? createResolver(catalog)
  const names = new Map(catalog.map((model) => [model.ref, model.name]))

  // Resolve once per raw name; a source repeats the same system many times.
  // A name served by several providers maps to every catalog copy, and the
  // match confidence weights the evidence: an exact name counts fully, a
  // fuzzy one proportionally less.
  const matches = new Map<string, readonly IdentityMatch[]>()
  for (const entry of scores) {
    if (!matches.has(entry.system)) matches.set(entry.system, resolve.all(entry.system))
  }

  // Percentiles are computed on the raw source entries, before a name fans
  // out to several provider copies, so duplicates cannot skew the ranking.
  const groups = new Map<string, BenchScore[]>()
  for (const entry of scores) {
    const passK = entry.conditions?.pass_k ?? 1
    const scaffold = entry.conditions?.scaffold ?? ""
    const key = `${entry.benchmark}|${entry.skill}|${passK}|${scaffold}`
    groups.set(key, [...(groups.get(key) ?? []), entry])
  }

  const observations = new Map<string, Observation[]>()
  for (const group of groups.values()) {
    const values = group.map((entry) => entry.value).sort((a, b) => a - b)
    const ranked = values.length >= MIN_GROUP

    for (const entry of group) {
      const refs = matches.get(entry.system) ?? []
      if (refs.length === 0) continue

      let value: number
      let groupWeight: number
      if (ranked) {
        const less = values.filter((candidate) => candidate < entry.value).length
        const equal = values.filter((candidate) => candidate === entry.value).length
        value = (less + equal / 2) / values.length
        groupWeight = 1
      } else {
        value = absolute(entry)
        groupWeight = 0.6
      }

      const weight =
        SOURCE_WEIGHT[entry.source] *
        KIND_WEIGHT[entry.kind] *
        (entry.weight ?? 1) *
        recency(entry.date, now) *
        groupWeight

      for (const match of refs) {
        const list = observations.get(`${match.ref}\u0000${entry.skill}`) ?? []
        list.push({
          value,
          weight: weight * match.confidence,
          evidence: `${entry.benchmark} ${entry.scale === "elo" ? Math.round(entry.value) : Math.round(entry.value * 10) / 10}`,
          source: entry.source,
        })
        observations.set(`${match.ref}\u0000${entry.skill}`, list)
      }
    }
  }

  const byModel = new Map<string, Map<Skill, SkillProfile>>()
  for (const [key, list] of observations) {
    const [ref, skill] = key.split("\u0000") as [string, Skill]
    const total = list.reduce((sum, entry) => sum + entry.weight, 0)
    if (total <= 0) continue

    const raw = list.reduce((sum, entry) => sum + entry.value * entry.weight, 0) / total
    const confidence = clamp01(total / FULL_CONFIDENCE)
    const value = (raw * total + 0.5 * PRIOR_STRENGTH) / (total + PRIOR_STRENGTH)

    const evidence = [...new Set(list.map((entry) => entry.evidence))].slice(0, 6)
    const profile: SkillProfile = {
      value: Number(value.toFixed(4)),
      confidence: Number(confidence.toFixed(3)),
      evidence,
    }

    const skills = byModel.get(ref) ?? new Map<Skill, SkillProfile>()
    skills.set(skill, profile)
    byModel.set(ref, skills)
  }

  const profiles: ModelProfile[] = []
  for (const [ref, skills] of byModel) {
    const present = SKILLS.filter((skill) => skills.has(skill))
    const weight = present.reduce((sum, skill) => sum + OVERALL_WEIGHT[skill], 0)
    const overall =
      weight > 0
        ? present.reduce(
            (sum, skill) => sum + OVERALL_WEIGHT[skill] * (skills.get(skill)?.value ?? 0),
            0,
          ) / weight
        : 0
    const confidence =
      present.length > 0
        ? present.reduce((sum, skill) => sum + (skills.get(skill)?.confidence ?? 0), 0) /
          present.length
        : 0

    const sources = [
      ...new Set(
        [...observations.entries()]
          .filter(([key]) => key.startsWith(`${ref}\u0000`))
          .flatMap(([, list]) => list.map((entry) => entry.source)),
      ),
    ].sort()

    profiles.push({
      model: ref,
      name: names.get(ref) ?? ref,
      skills: Object.fromEntries(skills),
      overall: Number(overall.toFixed(4)),
      confidence: Number(confidence.toFixed(3)),
      sources,
    })
  }

  profiles.sort((a, b) => b.overall - a.overall || a.model.localeCompare(b.model))

  const resolved = new Set([...matches.values()].flatMap((list) => list.map((match) => match.ref)))
    .size
  const unresolved = [...matches.values()].filter((list) => list.length === 0).length

  return { profiles, resolved, unresolved }
}

/** The best models for each skill, for the report and the dialog. */
export function leaders(
  profiles: readonly ModelProfile[],
  perSkill = 3,
): Array<{ skill: Skill; models: string[] }> {
  return SKILLS.flatMap((skill) => {
    const ranked = profiles
      .filter((profile) => (profile.skills[skill]?.confidence ?? 0) > 0)
      .sort(
        (a, b) =>
          (b.skills[skill]?.value ?? 0) - (a.skills[skill]?.value ?? 0) ||
          a.model.localeCompare(b.model),
      )
      .slice(0, perSkill)
      .map((profile) => profile.model)

    return ranked.length > 0 ? [{ skill, models: ranked }] : []
  })
}

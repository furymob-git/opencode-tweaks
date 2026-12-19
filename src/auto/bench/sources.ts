import type { BenchScore, BenchSourceId, Skill, SourceKind } from "./types"

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function number(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

interface ScoreInput {
  readonly system: string
  readonly benchmark: string
  readonly skill: Skill
  readonly value: number
  readonly scale: BenchScore["scale"]
  readonly source: BenchSourceId
  readonly kind: SourceKind
  readonly weight?: number
  readonly date?: string
  readonly conditions?: Readonly<Record<string, string | number | boolean>>
}

function score(input: ScoreInput): BenchScore {
  return {
    system: input.system,
    benchmark: input.benchmark,
    skill: input.skill,
    value: input.value,
    scale: input.scale,
    source: input.source,
    kind: input.kind,
    ...(input.weight === undefined ? {} : { weight: Math.max(0, Math.min(1, input.weight)) }),
    ...(input.date === undefined ? {} : { date: input.date }),
    ...(input.conditions === undefined ? {} : { conditions: input.conditions }),
  }
}

/** Keeps one score per system and benchmark, the best value. */
function dedupe(scores: readonly BenchScore[]): BenchScore[] {
  const best = new Map<string, BenchScore>()
  for (const entry of scores) {
    const key = `${entry.system}\u0000${entry.benchmark}\u0000${entry.skill}`
    const current = best.get(key)
    if (!current || entry.value > current.value) best.set(key, entry)
  }
  return [...best.values()]
}

const LMARENA_SKILLS: Readonly<Record<string, { skill: Skill; weight: number }>> = {
  overall: { skill: "preference", weight: 1 },
  coding: { skill: "coding", weight: 1 },
  math: { skill: "math", weight: 1 },
  instruction_following: { skill: "instruction", weight: 1 },
  hard_prompts: { skill: "reasoning", weight: 0.9 },
  hard_prompts_english: { skill: "reasoning", weight: 0.9 },
  multi_turn: { skill: "agentic", weight: 0.6 },
  creative_writing: { skill: "preference", weight: 0.6 },
  industry_mathematical: { skill: "math", weight: 0.5 },
  industry_software_and_it_services: { skill: "coding", weight: 0.6 },
  industry_medicine_and_healthcare: { skill: "knowledge", weight: 0.5 },
  industry_legal_and_government: { skill: "knowledge", weight: 0.5 },
  industry_business_and_management_and_financial_operations: { skill: "knowledge", weight: 0.5 },
}

/**
 * LMArena's human-preference rows. Ratings are Elo, so they keep their scale;
 * the vote count becomes the weight: a thousand battles are worth more than a
 * handful. Languages and style-control boards are left out.
 */
export function parseLmArena(rows: readonly unknown[]): BenchScore[] {
  const scores: BenchScore[] = []

  for (const entry of rows) {
    const row = record(record(entry)?.row ?? entry)
    if (!row) continue

    const system = text(row.model_name)
    const category = text(row.category)
    const rating = number(row.rating)
    if (!system || !category || rating === undefined) continue

    const mapping = LMARENA_SKILLS[category]
    if (!mapping) continue

    const votes = number(row.vote_count) ?? 0
    scores.push(
      score({
        system,
        benchmark: `lmarena/${category}`,
        skill: mapping.skill,
        value: rating,
        scale: "elo",
        source: "lmarena",
        kind: "independent",
        weight: mapping.weight * Math.max(0.2, Math.min(1, Math.sqrt(votes / 2000))),
        date: text(row.leaderboard_publish_date)?.slice(0, 10),
        conditions: { votes },
      }),
    )
  }

  return dedupe(scores)
}

/** The model name of a SWE-bench submission: tag, display name, then entry name. */
function sweModel(entry: Record<string, unknown>): string | undefined {
  for (const tag of array(entry.tags)) {
    const value = text(tag)
    const match = value?.match(/^model:\s*(.+)$/i)
    if (match?.[1]) return match[1]
  }

  const display = text(entry.model_display)
  if (display) return display

  const name = text(entry.name)
  if (!name) return undefined
  return name.split(" + ").pop()?.trim() ?? name
}

/**
 * SWE-bench's official leaderboards. Every board is a coding-agent result, so
 * it feeds both coding and agentic skill; the scaffold is kept as a condition.
 */
export function parseSweBench(data: unknown): BenchScore[] {
  const root = record(data)
  const scores: BenchScore[] = []

  for (const board of array(root?.leaderboards)) {
    const entry = record(board)
    const boardName = text(entry?.name)
    if (!entry || !boardName) continue

    for (const result of array(entry.results)) {
      const row = record(result)
      const system = row ? sweModel(row) : undefined
      const resolved = number(row?.resolved)
      if (!row || !system || resolved === undefined) continue

      const conditions: Record<string, string | number | boolean> = { board: boardName }
      const agent = text(row.agent)
      const effort = text(row.reasoning_effort)
      if (agent) conditions.agent = agent
      if (effort) conditions.reasoning_effort = effort

      for (const skill of ["coding", "agentic"] as const) {
        scores.push(
          score({
            system,
            benchmark: `swe-bench/${boardName.toLowerCase()}`,
            skill,
            value: resolved,
            scale: "percent",
            source: "swe-bench",
            kind: "official",
            weight: skill === "coding" ? 1 : 0.7,
            date: text(row.date),
            conditions,
          }),
        )
      }
    }
  }

  return dedupe(scores)
}

function yamlValue(line: string, key: string): string | undefined {
  const match = line.match(new RegExp(`^\\s*${key}:\\s*(.+?)\\s*$`))
  return match?.[1]?.replace(/^["']|["']$/g, "")
}

/**
 * Aider's polyglot leaderboard. The file is a flat YAML list written by Aider
 * itself, so a small line reader is enough and keeps the plugin dependency-free.
 */
export function parseAider(yaml: string): BenchScore[] {
  const scores: BenchScore[] = []
  let entry: Record<string, string> = {}

  const flush = () => {
    const system = entry.model
    const pass = number(entry.pass_rate_1) ?? number(entry.pass_rate_2)
    if (system && pass !== undefined) {
      scores.push(
        score({
          system,
          benchmark: "aider/polyglot",
          skill: "coding",
          value: pass,
          scale: "percent",
          source: "aider",
          kind: "official",
          weight: 0.9,
          conditions: {
            ...(entry.edit_format ? { edit_format: entry.edit_format } : {}),
            ...(entry.test_cases ? { test_cases: Number(entry.test_cases) } : {}),
          },
        }),
      )
    }
    entry = {}
  }

  for (const line of yaml.split(/\r?\n/)) {
    if (/^\s*-\s+/.test(line)) {
      flush()
      const first = line.replace(/^\s*-\s+/, "")
      const key = first.split(":")[0]?.trim()
      const value = first.slice(first.indexOf(":") + 1).trim()
      if (key) entry[key] = value.replace(/^["']|["']$/g, "")
      continue
    }
    for (const key of ["model", "edit_format", "pass_rate_1", "pass_rate_2", "test_cases"]) {
      const value = yamlValue(line, key)
      if (value !== undefined) entry[key] = value
    }
  }
  flush()

  return dedupe(scores)
}

interface SkillShare {
  readonly skill: Skill
  readonly weight: number
}

/** What a tracked benchmark measures. Unknown IDs fall back to reasoning. */
export function trackerSkills(id: string): SkillShare[] {
  const key = id.toLowerCase()

  if (/lmarena|arena-text/.test(key)) return [{ skill: "preference", weight: 1 }]
  if (/aime|frontiermath|(^|-)math|gsm8k|matharena/.test(key)) return [{ skill: "math", weight: 1 }]
  if (
    /aider|swe-bench|livecodebench|humaneval|mbpp|benchcad|mle-bench|paperbench|cybench/.test(key)
  ) {
    return [
      { skill: "coding", weight: 1 },
      { skill: "agentic", weight: 0.5 },
    ]
  }
  if (
    /terminal-bench|tau2?-bench|osworld|webarena|androidworld|automationbench|fieldworkarena|gaia|deepsearchqa|browsecomp/.test(
      key,
    )
  ) {
    return [{ skill: "agentic", weight: 1 }]
  }
  if (/bfcl|tool-decathlon/.test(key)) return [{ skill: "tools", weight: 1 }]
  if (/ifeval|drop|screenspot/.test(key)) return [{ skill: "instruction", weight: 0.8 }]
  if (
    /mmlu|simpleqa|truthfulqa|hellaswag|winogrande|gpqa|hle|omniscience|ruler|healthbench|gdpval|mmmu/.test(
      key,
    )
  ) {
    return [
      { skill: "knowledge", weight: 1 },
      { skill: "reasoning", weight: 0.7 },
    ]
  }
  if (/bbh|arc-agi/.test(key)) return [{ skill: "reasoning", weight: 1 }]

  return [{ skill: "reasoning", weight: 0.5 }]
}

function trackerKind(value: unknown): SourceKind {
  const kind = text(value)?.toLowerCase() ?? ""
  if (kind.includes("independent")) return "independent"
  if (kind.includes("self")) return "self-reported"
  return "official"
}

/**
 * One benchmark file from the llm-benchmarks-tracker. Entries carry the source
 * kind and execution conditions, so a self-reported number is down-weighted and
 * pass@k stays visible to the aggregator.
 */
export function parseTracker(id: string, data: unknown): BenchScore[] {
  const root = record(data)
  const scores: BenchScore[] = []

  for (const item of array(root?.results)) {
    const row = record(item)
    if (!row) continue

    const system = text(row.system)
    const value = number(row.value)
    if (!system || value === undefined) continue

    const conditions = record(row.conditions)
    const kept: Record<string, string | number | boolean> = {}
    for (const [key, entry] of Object.entries(conditions ?? {})) {
      if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
        kept[key] = entry
      }
    }

    const source = record(row.source)
    for (const share of trackerSkills(id)) {
      scores.push(
        score({
          system,
          benchmark: `tracker/${id}`,
          skill: share.skill,
          value,
          scale: "percent",
          source: "tracker",
          kind: trackerKind(source?.kind),
          weight: share.weight,
          date: text(row.date),
          conditions: kept,
        }),
      )
    }
  }

  return dedupe(scores)
}

const ULTRABENCH_SKILLS: Readonly<Record<string, readonly SkillShare[]>> = {
  aime: [{ skill: "math", weight: 1 }],
  arc_agi_2: [{ skill: "reasoning", weight: 1 }],
  arena_elo: [{ skill: "preference", weight: 1 }],
  gpqa_diamond: [
    { skill: "knowledge", weight: 1 },
    { skill: "reasoning", weight: 0.8 },
  ],
  hle: [
    { skill: "reasoning", weight: 1 },
    { skill: "knowledge", weight: 0.8 },
  ],
  livebench: [
    { skill: "reasoning", weight: 0.6 },
    { skill: "instruction", weight: 0.4 },
    { skill: "coding", weight: 0.3 },
  ],
  mmlu_pro: [{ skill: "knowledge", weight: 1 }],
  swe_bench_verified: [
    { skill: "coding", weight: 1 },
    { skill: "agentic", weight: 0.6 },
  ],
  tau_bench: [
    { skill: "agentic", weight: 1 },
    { skill: "tools", weight: 0.6 },
  ],
  terminal_bench: [
    { skill: "agentic", weight: 1 },
    { skill: "coding", weight: 0.6 },
  ],
}

/**
 * ULTRABENCH's single leaderboard payload: 400+ models with up to ten
 * canonical benchmarks, each carrying a raw value, a trust grade and the
 * conditions of the run. The trust grade becomes the source kind and the
 * weight, so a vendor-reported number counts less than a measured one.
 */
export function parseUltraBench(data: unknown): BenchScore[] {
  const root = record(data)
  const container = record(root?.data) ?? root
  const scores: BenchScore[] = []

  for (const item of array(container?.models)) {
    const row = record(item)
    if (!row) continue

    const system = text(row.display_name) ?? text(row.id)
    if (!system) continue

    for (const [key, value] of Object.entries(record(row.scores) ?? {})) {
      const entry = record(value)
      const raw = number(entry?.raw)
      const mapping = ULTRABENCH_SKILLS[key]
      if (raw === undefined || !mapping) continue

      const trust = number(entry?.trust) ?? 1
      const weight = Math.min(1, 0.3 + trust / 4)
      const date = text(entry?.measured_date)?.slice(0, 10)
      const config = text(entry?.config)

      for (const share of mapping) {
        scores.push(
          score({
            system,
            benchmark: `ultrabench/${key}`,
            skill: share.skill,
            value: raw,
            scale: key === "arena_elo" ? "elo" : "percent",
            source: "ultrabench",
            kind: trust >= 3 ? "official" : trust >= 2 ? "independent" : "self-reported",
            weight: share.weight * weight,
            ...(date ? { date } : {}),
            ...(config ? { conditions: { config } } : {}),
          }),
        )
      }
    }
  }

  return dedupe(scores)
}

const LIVEBENCH_SKILLS: Readonly<Record<string, Skill>> = {
  AMPS_Hard: "math",
  code_completion: "coding",
  code_generation: "coding",
  connections: "reasoning",
  consecutive_events: "reasoning",
  integrals_with_game: "math",
  javascript: "coding",
  logic_with_navigation: "reasoning",
  math_comp: "math",
  olympiad: "math",
  paraphrase: "instruction",
  plot_unscrambling: "math",
  python: "coding",
  simplify: "math",
  spatial: "reasoning",
  story_generation: "preference",
  summarize: "instruction",
  tablejoin: "instruction",
  tablereformat: "instruction",
  theory_of_mind: "reasoning",
  typescript: "coding",
  typos: "instruction",
  zebra_puzzle: "reasoning",
}

/**
 * LiveBench's latest table. The first column is the model and every other
 * column is a task category; the header names them, so a new category is
 * ignored rather than mis-read.
 */
export function parseLiveBench(csv: string, date?: string): BenchScore[] {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== "")
  const header =
    lines
      .shift()
      ?.split(",")
      .map((cell) => cell.trim()) ?? []
  if (header.length < 2) return []

  const scores: BenchScore[] = []
  for (const line of lines) {
    const cells = line.split(",")
    const system = cells[0]?.trim()
    if (!system) continue

    for (let index = 1; index < header.length; index++) {
      const column = header[index]
      const skill = column ? LIVEBENCH_SKILLS[column] : undefined
      const value = number(cells[index])
      if (!column || !skill || value === undefined) continue

      scores.push(
        score({
          system,
          benchmark: `livebench/${column}`,
          skill,
          value,
          scale: "percent",
          source: "livebench",
          kind: "official",
          weight: 0.7,
          date,
        }),
      )
    }
  }

  return dedupe(scores)
}

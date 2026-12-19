/** A file the probe can ask about. */
export interface CalibrationSource {
  readonly path: string
  readonly text: string
}

export type CalibrationKind = "symbol" | "count" | "path"

/** One question with a deterministic answer. */
export interface CalibrationTask {
  readonly id: string
  readonly kind: CalibrationKind
  readonly prompt: string
  /** Every answer that counts as correct, so one valid name is not the only one. */
  readonly expected: readonly string[]
}

export interface CalibrationAnswer {
  readonly taskID: string
  readonly model: string
  readonly answer: string
}

/** Beta counts per model; weighted so fractional outcomes still fit. */
export interface ModelPrior {
  readonly model: string
  readonly successes: number
  readonly failures: number
}

export interface CalibrationModel {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
  /** The router's hard filter: a probe never spends money. */
  readonly free: boolean
}

export interface CalibrationOps {
  readonly tasks: readonly CalibrationTask[]
  readonly models: readonly CalibrationModel[]
  ask(model: CalibrationModel, prompt: string): Promise<string>
  /** Observes each raw answer, for a live run's log. */
  readonly onAnswer?: (model: CalibrationModel, task: CalibrationTask, answer: string) => void
  readonly priors?: readonly ModelPrior[]
  /** Tasks per model, so a big repo stays bounded. */
  readonly perTask?: number
}

export interface CalibrationEntry {
  readonly model: string
  readonly passed: number
  readonly total: number
  readonly agreement: number
  readonly score: number
}

export interface CalibrationReport {
  readonly entries: readonly CalibrationEntry[]
  readonly skipped: readonly string[]
  readonly calls: number
}

const EXPORT =
  /export\s+(?:async\s+)?(?:function|const|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g

function basename(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path
}

function symbols(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(EXPORT)) {
    const name = match[1]
    if (name && !found.includes(name)) found.push(name)
  }
  return found
}

/**
 * Verifiable questions built from real files: a symbol, how many exports a
 * file has, and which file declares a unique symbol. No model is involved in
 * making them, so the same repo always produces the same probe.
 */
export function microTasks(sources: readonly CalibrationSource[], limit = 8): CalibrationTask[] {
  // The model sees this excerpt, so every expected answer is computed from it,
  // never from the hidden rest of the file.
  const perFile = sources.map((source) => {
    const excerpt = source.text.slice(0, 2400)
    return { path: source.path, excerpt, symbols: symbols(excerpt) }
  })
  const owners = new Map<string, string[]>()
  for (const file of perFile) {
    for (const symbol of file.symbols) {
      owners.set(symbol, [...(owners.get(symbol) ?? []), file.path])
    }
  }

  const tasks: CalibrationTask[] = []
  for (const file of perFile) {
    const [first] = file.symbols
    if (!first) continue

    const shown = `Here is the beginning of ${file.path}:\n\`\`\`\n${file.excerpt}\n\`\`\`\n`

    tasks.push({
      id: `symbol:${file.path}`,
      kind: "symbol",
      prompt: `${shown}Name one exported symbol. Answer with the name only.`,
      expected: file.symbols,
    })
    tasks.push({
      id: `count:${file.path}`,
      kind: "count",
      prompt: `${shown}How many exported symbols does this excerpt declare? Answer with a number only.`,
      expected: [String(file.symbols.length)],
    })

    const unique = file.symbols.find((symbol) => owners.get(symbol)?.length === 1)
    if (unique) {
      tasks.push({
        id: `path:${unique}`,
        kind: "path",
        prompt: `${shown}Which file is this excerpt from? Answer with the path only.`,
        expected: [file.path, basename(file.path)],
      })
    }

    if (tasks.length >= limit) break
  }

  return tasks.slice(0, limit)
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\\/]+/g, "/")
    .replace(/[`'"*._()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/** Whether an answer satisfies the task's deterministic check. */
export function checkTask(task: CalibrationTask, answer: string): boolean {
  const value = normalize(answer)

  if (task.kind === "count") {
    const number = value.match(/\d+/)?.[0]
    return task.expected.some((expected) => number === normalize(expected))
  }

  return task.expected.some((expected) => value.includes(normalize(expected)))
}

/**
 * Agreement with the majority answer of each task. A task where every model
 * disagrees has no majority and gives no point.
 */
export function consensus(answers: readonly CalibrationAnswer[]): Map<string, number> {
  const byTask = new Map<string, CalibrationAnswer[]>()
  for (const answer of answers) {
    byTask.set(answer.taskID, [...(byTask.get(answer.taskID) ?? []), answer])
  }

  const scores = new Map<string, number>()
  for (const group of byTask.values()) {
    const counts = new Map<string, number>()
    for (const answer of group) {
      const key = normalize(answer.answer)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }

    const best = Math.max(...counts.values())
    const winners = [...counts].filter(([, count]) => count === best)
    if (winners.length !== 1) continue

    const majority = winners[0]?.[0]
    for (const answer of group) {
      if (normalize(answer.answer) === majority) {
        scores.set(answer.model, (scores.get(answer.model) ?? 0) + 1)
      }
    }
  }

  return scores
}

/** Adds one observed outcome to the prior. */
export function anchor(prior: ModelPrior, passed: boolean, weight = 1): ModelPrior {
  return passed
    ? { ...prior, successes: prior.successes + weight }
    : { ...prior, failures: prior.failures + weight }
}

/** Mean of the Beta posterior, starting from a neutral prior. */
export function posterior(prior: ModelPrior): number {
  return (prior.successes + 1) / (prior.successes + prior.failures + 2)
}

/** Best model first, by posterior then by name. */
export function rankModels(priors: readonly ModelPrior[]): ModelPrior[] {
  return [...priors].sort((a, b) => posterior(b) - posterior(a) || a.model.localeCompare(b.model))
}

const modelRef = (model: CalibrationModel) =>
  `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`

/**
 * Runs the probe on free models only, scores each answer, then ranks by the
 * anchored posterior with consensus as a tie-break. A paid model is skipped
 * and reported, never called.
 */
export async function runCalibration(ops: CalibrationOps): Promise<CalibrationReport> {
  const free = ops.models.filter((model) => model.free)
  const skipped = ops.models.filter((model) => !model.free).map(modelRef)
  const tasks = ops.tasks.slice(0, Math.max(0, ops.perTask ?? ops.tasks.length))

  const priors = new Map<string, ModelPrior>(
    free.map((model) => [
      modelRef(model),
      ops.priors?.find((prior) => prior.model === modelRef(model)) ?? {
        model: modelRef(model),
        successes: 0,
        failures: 0,
      },
    ]),
  )

  const answers: CalibrationAnswer[] = []
  let calls = 0

  for (const model of free) {
    let broken = false
    for (const task of tasks) {
      calls++
      let answer: string
      try {
        answer = await ops.ask(model, task.prompt)
      } catch {
        // A rate-limited or unavailable model is not a quality signal: it is
        // dropped from the ranking instead of being scored as wrong.
        broken = true
        break
      }
      ops.onAnswer?.(model, task, answer)
      answers.push({ taskID: task.id, model: modelRef(model), answer })
      const current = priors.get(modelRef(model))
      if (current) priors.set(modelRef(model), anchor(current, checkTask(task, answer)))
    }
    if (broken) {
      skipped.push(modelRef(model))
      priors.delete(modelRef(model))
    }
  }

  const agreement = consensus(answers)
  const entries: CalibrationEntry[] = [...priors.values()].map((prior) => {
    const total = prior.successes + prior.failures
    return {
      model: prior.model,
      passed: prior.successes,
      total,
      agreement: agreement.get(prior.model) ?? 0,
      score: posterior(prior),
    }
  })

  entries.sort(
    (a, b) => b.score - a.score || b.agreement - a.agreement || a.model.localeCompare(b.model),
  )

  return { entries, skipped, calls }
}

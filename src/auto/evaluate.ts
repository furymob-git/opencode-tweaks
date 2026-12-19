import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { type CommandRunner, processRunner } from "./git-merge"
import { type AutoModel, isFreeModel } from "./models"

/** One reproducible task with its own files and checks. */
export interface GoldenCase {
  readonly id: string
  readonly task: string
  readonly files: Readonly<Record<string, string>>
  readonly checks: readonly GoldenCheck[]
}

export interface GoldenCheck {
  readonly command: readonly string[]
  /** Whether the command must succeed or must fail. */
  readonly expect: "pass" | "fail"
}

export interface CheckResult {
  readonly command: string
  readonly ok: boolean
  readonly code: number
  readonly output: string
}

export interface CaseResult {
  readonly id: string
  readonly passed: boolean
  readonly checks: readonly CheckResult[]
  readonly directory?: string
  readonly error?: string
  readonly durationMs: number
}

export interface EvaluationReport {
  readonly results: readonly CaseResult[]
  readonly passed: number
  readonly total: number
  /** Every run is free: the solver refuses a paid model. */
  readonly cost: 0
}

export interface EvaluateOptions {
  /** Parent directory for the fixture checkouts. */
  readonly root?: string
  readonly cases: readonly GoldenCase[]
  readonly solve: (test: GoldenCase, directory: string) => Promise<void>
  readonly run?: CommandRunner
  /** Keep a checkout for inspection. Failed cases are kept by default. */
  readonly keep?: "never" | "failed" | "always"
  readonly now?: () => number
}

/** Small golden cases that need only node, no install. */
export const GOLDEN_CASES: readonly GoldenCase[] = [
  {
    id: "bugfix-sum",
    task: "Fix math.mjs so add returns the sum of its arguments. Do not change check.mjs.",
    files: {
      "math.mjs": "export const add = (a, b) => a - b\n",
      "check.mjs":
        'import { add } from "./math.mjs"\nif (add(2, 3) !== 5) { console.error("add is wrong"); process.exit(1) }\n',
    },
    checks: [{ command: ["node", "check.mjs"], expect: "pass" }],
  },
  {
    id: "feature-slug",
    task: "Add a slug(text) export to text.mjs that lowercases and replaces spaces with dashes.",
    files: {
      "text.mjs": "export const upper = (text) => text.toUpperCase()\n",
      "check.mjs":
        'import { slug } from "./text.mjs"\nif (slug("Hello World") !== "hello-world") { console.error("slug is wrong"); process.exit(1) }\n',
    },
    checks: [{ command: ["node", "check.mjs"], expect: "pass" }],
  },
  {
    id: "negative-control",
    task: "This case must fail: the check file is intentionally unsatisfiable.",
    files: {
      "check.mjs": 'console.error("always fails")\nprocess.exit(1)\n',
    },
    checks: [{ command: ["node", "check.mjs"], expect: "pass" }],
  },
]

function writeFiles(directory: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    const target = join(directory, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
}

/**
 * Runs every golden case in its own checkout: write the files, initialize a
 * git repository, let the solver work, then run the checks. A case passes when
 * every check reaches its expected exit state.
 */
export async function evaluateCases(options: EvaluateOptions): Promise<EvaluationReport> {
  const run = options.run ?? processRunner()
  const now = options.now ?? Date.now
  const keep = options.keep ?? "failed"
  const root = options.root ?? tmpdir()
  const results: CaseResult[] = []

  for (const test of options.cases) {
    const started = now()
    const directory = mkdtempSync(join(root, `auto-eval-${test.id}-`))
    let error: string | undefined
    const checks: CheckResult[] = []

    try {
      writeFiles(directory, test.files)
      await run(["git", "init", "-q"], directory)
      await run(["git", "config", "user.email", "auto@example.test"], directory)
      await run(["git", "config", "user.name", "Auto Test"], directory)
      await run(["git", "add", "-A"], directory)
      await run(["git", "commit", "-q", "-m", "fixture"], directory)

      await options.solve(test, directory)

      for (const check of test.checks) {
        const result = await run(check.command, directory)
        checks.push({
          command: check.command.join(" "),
          ok: (result.code === 0) === (check.expect === "pass"),
          code: result.code,
          output: `${result.stdout}\n${result.stderr}`.trim().slice(0, 2000),
        })
      }
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }

    const passed = error === undefined && checks.every((check) => check.ok)
    const durationMs = now() - started
    const kept = keep === "always" || (keep === "failed" && !passed)

    if (!kept) rmSync(directory, { recursive: true, force: true })
    results.push({
      id: test.id,
      passed,
      checks,
      ...(kept ? { directory } : {}),
      ...(error ? { error } : {}),
      durationMs,
    })
  }

  return {
    results,
    passed: results.filter((result) => result.passed).length,
    total: results.length,
    cost: 0,
  }
}

export interface SolverSessionContext {
  readonly session: {
    create(input: {
      readonly parentID?: string
      readonly agent: string
      readonly title?: string
      readonly model?: {
        readonly providerID: string
        readonly id: string
        readonly variant?: string
      }
      readonly location?: { readonly directory: string }
    }): Promise<unknown>
    prompt(input: { readonly sessionID: string; readonly text: string }): Promise<unknown>
    wait(input: { readonly sessionID: string }): Promise<unknown>
    interrupt(input: { readonly sessionID: string }): Promise<unknown>
  }
}

export interface SolverOptions {
  readonly agent?: string
  readonly timeoutMs?: number
}

/**
 * A solver backed by a real Auto session in the fixture checkout. It refuses a
 * paid model before creating anything, so a golden run can never spend money.
 */
export function autoSolver(
  context: SolverSessionContext,
  model: AutoModel,
  options: SolverOptions = {},
): (test: GoldenCase, directory: string) => Promise<void> {
  if (!isFreeModel(model)) throw new Error(`evaluation needs a free model, got ${model.id}`)

  return async (test, directory) => {
    const created = (await context.session.create({
      agent: options.agent ?? "auto",
      title: `golden ${test.id}`,
      model: { providerID: model.providerID, id: model.id },
      location: { directory },
    })) as { id?: string }
    const sessionID = created?.id
    if (!sessionID) throw new Error("the evaluation session has no id")

    const checks = test.checks.map((check) => check.command.join(" ")).join(" && ")
    await context.session.prompt({
      sessionID,
      text: `${test.task}\n\nVerify with: ${checks}\nWork only in this directory and finish with a short report.`,
    })

    const timeout = options.timeoutMs ?? 5 * 60_000
    let timer: ReturnType<typeof setTimeout> | undefined
    const expiry = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeout)
    })

    const outcome = await Promise.race([
      context.session.wait({ sessionID }).then(() => "done" as const),
      expiry,
    ])
    if (timer) clearTimeout(timer)

    if (outcome === "timeout") {
      await context.session.interrupt({ sessionID }).catch(() => {})
      throw new Error(`golden ${test.id} timed out`)
    }
  }
}

/** Whether a directory still exists, for a caller that inspects a kept case. */
export function kept(directory: string | undefined): boolean {
  return directory !== undefined && existsSync(directory)
}

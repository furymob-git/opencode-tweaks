import { type CandidateResult, ideaPrompt, selectCandidate } from "./best-of-n"
import type { CommitInput, CommitResult } from "./commit"
import { buildLadder, escalate, type LadderEntry } from "./escalation"
import {
  type DelegationLimits,
  delegationPermissions,
  ownedFiles,
  type PermissionRule,
} from "./limits"
import {
  cleanupWorktree,
  isGitWorkspace,
  linkNodeModules,
  prepareWorktree,
  unlinkNodeModules,
  type WorktreeContext,
  type WorktreeRef,
  worktreeID,
} from "./worktree"

export type DelegateRole = "scout" | "planner" | "worker" | "reviewer" | "integrator"

export const DELEGATE_ROLES: readonly DelegateRole[] = [
  "scout",
  "planner",
  "worker",
  "reviewer",
  "integrator",
]

/** Roles that never edit files, so several candidates can share the workspace. */
const READ_ONLY_ROLES: ReadonlySet<DelegateRole> = new Set(["scout", "planner", "reviewer"])

/** Whether a role only reads, which makes best-of-N safe without a worktree. */
export function isReadOnlyRole(role: DelegateRole): boolean {
  return READ_ONLY_ROLES.has(role)
}

/**
 * How many children one call may start: N only for a read-only fan-out. The
 * budget estimate uses it too, so a fan-out is never charged as one task.
 */
export function plannedCandidates(options: DelegateOptions, role: DelegateRole): number {
  const count = Math.max(1, Math.min(3, Math.floor(options.candidatesFor?.(role) ?? 1)))
  return count > 1 && isReadOnlyRole(role) ? count : 1
}

/** A structured brief the conductor sends to one subagent. */
export interface DelegateInput {
  readonly role: DelegateRole
  readonly brief: string
  readonly title?: string
  readonly files: readonly string[]
  readonly acceptance?: string
  readonly verify: readonly string[]
  /** Per-call override of the worktree policy. */
  readonly worktree?: boolean
  /** Difficulty 0..5 of this task, which picks the effort variant. */
  readonly effort?: number
  /** Extra narrowing enforced on the child session, not just asked in the brief. */
  readonly limits?: DelegationLimits
}

export interface ModelRef {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export interface DelegateResult {
  readonly sessionID: string
  readonly role: DelegateRole
  readonly status: "done" | "failed" | "rejected"
  readonly report?: string
  readonly data?: unknown
  readonly error?: string
  /** The isolated checkout, kept after success for the integrator. */
  readonly worktree?: string
  /** The branch holding the worker's commit, ready for the merge queue. */
  readonly branch?: string
  readonly committed?: boolean
  /** Every model attempted for this task, oldest first. */
  readonly models?: readonly string[]
  /** Child sessions started for this task. */
  readonly attempts?: number
  /** How the best-of-N winner was chosen, with a note for a follow-up worker. */
  readonly selection?: {
    readonly chosen: string
    readonly ranked: readonly string[]
    readonly reason: string
    readonly idea?: string
  }
}

export interface DelegateSessionContext {
  readonly session: {
    get(input: { readonly sessionID: string }): Promise<unknown>
    create(input: {
      readonly parentID: string
      readonly agent: string
      readonly title?: string
      readonly model?: ModelRef
      readonly location?: { readonly directory: string }
      readonly permissions?: readonly PermissionRule[]
    }): Promise<unknown>
    prompt(input: { readonly sessionID: string; readonly text: string }): Promise<unknown>
    wait(input: { readonly sessionID: string }): Promise<unknown>
    context(input: { readonly sessionID: string }): Promise<readonly unknown[]>
    interrupt(input: { readonly sessionID: string }): Promise<unknown>
    move(input: { readonly sessionID: string; readonly directory: string }): Promise<unknown>
  }
  readonly worktree?: WorktreeContext["worktree"]
}

export interface DelegateOptions {
  readonly agentFor: (role: DelegateRole) => string
  /** The routed model; `effort` is the task's difficulty when it has one. */
  readonly modelFor: (role: DelegateRole, effort?: number) => ModelRef | undefined
  /** The effort a role asks for when the task does not set one. */
  readonly effortFor?: (role: DelegateRole) => number
  /** Recomputes the effort variant of a model on an escalated retry. */
  readonly variantFor?: (model: ModelRef, effort: number) => string | undefined
  /** Deepest session allowed to delegate. Auto is 0, its worker 1. */
  readonly maxDepth?: number
  readonly timeoutMs?: number
  /** Whether this role gets its own worktree. Defaults to no isolation. */
  readonly worktreeFor?: (role: DelegateRole, parallel: boolean) => boolean
  /** Whether a directory is inside a git checkout. Defaults to the real check. */
  readonly gitWorkspace?: (directory: string) => boolean
  /** Writers in flight, shared per plugin instance, for that decision. */
  readonly activeWriters?: { value: number }
  /** Commits the worker's changes so the branch can be integrated. */
  readonly commit?: (input: CommitInput) => Promise<CommitResult>
  /** Quality ladder for a role, weakest first. Escalation only runs when set. */
  readonly ladderFor?: (role: DelegateRole) => readonly LadderEntry[]
  /** Escalations allowed after the first attempt. Defaults to 2. */
  readonly maxEscalations?: number
  /** Best-of-N candidates for a read-only role. 1 disables it. */
  readonly candidatesFor?: (role: DelegateRole) => number
  /** Whether a finished role is reviewed and repaired before acceptance. */
  readonly reviewFor?: (role: DelegateRole) => boolean
  /** Repair rounds after a review finds problems. Defaults to 3, 0 disables. */
  readonly repairs?: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : []
}

export function isDelegateRole(value: unknown): value is DelegateRole {
  return typeof value === "string" && (DELEGATE_ROLES as readonly string[]).includes(value)
}

/** Reads a tool call. The brief is the only required field; role defaults to worker. */
export function parseDelegateInput(value: unknown): DelegateInput | undefined {
  const item = record(value)
  const brief = stringValue(item?.brief)?.trim()
  if (!item || !brief) return undefined

  const limits = parseLimits(item.limits)
  const effort =
    typeof item.effort === "number" && Number.isFinite(item.effort)
      ? Math.max(0, Math.min(5, Math.round(item.effort)))
      : undefined

  return {
    role: isDelegateRole(item.role) ? item.role : "worker",
    brief,
    title: stringValue(item.title)?.trim(),
    files: stringList(item.files),
    acceptance: stringValue(item.acceptance)?.trim(),
    verify: stringList(item.verify),
    worktree: typeof item.worktree === "boolean" ? item.worktree : undefined,
    ...(effort === undefined ? {} : { effort }),
    ...(limits ? { limits } : {}),
  }
}

/** Reads the optional narrowing, keeping only non-empty lists. */
export function parseLimits(value: unknown): DelegationLimits | undefined {
  const item = record(value)
  if (!item) return undefined

  const deny = stringList(item.deny)
  const commands = stringList(item.commands)
  if (deny.length === 0 && commands.length === 0) return undefined

  return {
    ...(deny.length > 0 ? { deny } : {}),
    ...(commands.length > 0 ? { commands } : {}),
  }
}

/** Roles that may edit files, so their owned paths can be enforced. */
export function isWriterRole(role: DelegateRole): boolean {
  return role === "worker" || role === "integrator"
}

/** The message the child receives. Everything variable stays at the end. */
export function briefText(input: DelegateInput): string {
  const lines = [`Goal: ${input.brief}`]
  if (input.files.length > 0) {
    lines.push(`Owned files: ${input.files.join(", ")}`)
    if (isWriterRole(input.role)) {
      lines.push("Editing is enforced to these paths; reading stays open.")
    }
  }
  if (input.acceptance) lines.push(`Acceptance: ${input.acceptance}`)
  if (input.verify.length > 0) lines.push(`Verify with: ${input.verify.join(" && ")}`)
  if (input.limits?.deny?.length) {
    lines.push(`Denied tools (enforced): ${input.limits.deny.join(", ")}`)
  }
  if (isWriterRole(input.role) && input.limits?.commands?.length) {
    lines.push(
      `Shell commands allowed (enforced): ${input.limits.commands.join(" | ")}. Anything else is denied.`,
    )
  }
  lines.push(
    'Return only JSON: {"status":"done|blocked","summary":"...","files":["..."],"tests":{"command":"...","passed":true},"blockers":["..."]}',
  )
  return lines.join("\n")
}

/** The last assistant text of a child conversation, with its JSON when it is one. */
export function lastReport(
  messages: readonly unknown[],
): { readonly text: string; readonly data?: unknown } | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = record(messages[index])
    if (message?.type !== "assistant") continue

    const content = message.content
    if (!Array.isArray(content)) continue

    for (let part = content.length - 1; part >= 0; part--) {
      const item = record(content[part])
      if (item?.type !== "text") continue

      const text = stringValue(item.text)?.trim()
      if (!text) continue

      if (text.startsWith("{")) {
        try {
          return { text, data: JSON.parse(text) }
        } catch {
          // A truncated or prose-wrapped object still counts as a report.
        }
      }
      return { text }
    }
  }

  return undefined
}

/** How many parents a session has. Auto is 0, its direct child 1. */
export async function sessionDepth(
  context: DelegateSessionContext,
  sessionID: string,
): Promise<number> {
  let depth = 0
  const seen = new Set<string>()
  let current = record(await context.session.get({ sessionID }))

  while (current && typeof current.parentID === "string" && !seen.has(current.parentID)) {
    seen.add(current.parentID)
    depth++
    current = record(await context.session.get({ sessionID: current.parentID }))
  }

  return depth
}

async function waitFor(
  work: Promise<unknown>,
  timeoutMs: number,
  onTimeout: () => Promise<void>,
): Promise<"done" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs)
  })

  const outcome = await Promise.race([work.then(() => "done" as const), timeout])
  if (timer) clearTimeout(timer)
  if (outcome === "timeout") await onTimeout()
  return outcome
}

function modelKey(model: ModelRef): string {
  return `${model.providerID}/${model.id}`
}

/** Splits `provider/model` at the first slash; the model ID may contain slashes. */
function parseModelRef(ref: string): ModelRef | undefined {
  const slash = ref.indexOf("/")
  if (slash <= 0 || slash === ref.length - 1) return undefined
  return { providerID: ref.slice(0, slash), id: ref.slice(slash + 1) }
}

function titleOf(input: DelegateInput): string {
  return input.title ?? `${input.role}: ${input.brief.slice(0, 60)}`
}

function rejected(role: DelegateRole, error: string): DelegateResult {
  return { sessionID: "", role, status: "rejected", error }
}

function failure(role: DelegateRole, error: unknown): DelegateResult {
  return {
    sessionID: "",
    role,
    status: "failed",
    error: error instanceof Error ? error.message : String(error),
  }
}

/** The retry brief: the goal plus a short failure summary, never the transcript. */
export function retryBrief(
  input: DelegateInput,
  failure: DelegateResult,
  attempt: number,
): DelegateInput {
  const reason = failure.error ?? "the attempt did not finish"
  const report = failure.report?.slice(0, 400)

  return {
    ...input,
    brief: [
      input.brief,
      "",
      `Attempt ${attempt} failed: ${reason}.`,
      ...(report ? [`Short report of the failed attempt: ${report}`] : []),
      "Try a different approach and verify your work before finishing.",
    ].join("\n"),
  }
}

/** Scores one child report for the best-of-N selector. */
export function candidateFrom(result: DelegateResult, index = 0): CandidateResult {
  const data = record(result.data)
  const tests = record(data?.tests)
  const verdict = stringValue(data?.verdict)
  const findings = Array.isArray(data?.findings) ? data.findings : []
  const blockers = findings.filter(
    (finding) => stringValue(record(finding)?.severity) === "blocker",
  ).length
  const done = result.status === "done"
  const summary = stringValue(data?.summary) ?? result.report?.slice(0, 200)

  return {
    id: result.sessionID || `candidate-${index + 1}`,
    testsPassed: done && (tests?.passed === true || verdict === "pass"),
    reviewScore: done ? (verdict === "pass" ? 2 : verdict === "fail" ? -1 : 0) - blockers : -100,
    diffLines: 0,
    ...(summary ? { summary } : {}),
  }
}

/**
 * The blocking findings of a review, as a short note for the worker. A failed
 * verdict without a specific finding still blocks, so it cannot pass silently.
 */
export function reviewFindings(data: unknown): string | undefined {
  const item = record(data)
  if (!item) return undefined

  const findings = (Array.isArray(item.findings) ? item.findings : []).flatMap((finding) => {
    const entry = record(finding)
    if (!entry) return []
    const severity = stringValue(entry.severity)
    if (severity !== "blocker" && severity !== "major") return []

    const where = stringValue(entry.file) ?? "?"
    const issue = stringValue(entry.issue) ?? "issue"
    const fix = stringValue(entry.fix)
    return [`- [${severity}] ${where}: ${issue}${fix ? ` (fix: ${fix})` : ""}`]
  })

  if (findings.length > 0) return findings.join("\n")
  if (stringValue(item.verdict) === "fail") {
    return "- the reviewer rejected the work without a specific finding"
  }
  return undefined
}

/** What the reviewer child receives: the task, its acceptance and the report. */
function reviewBrief(input: DelegateInput, worker: DelegateResult): string {
  return [
    `Review the work of ${input.role} for this task.`,
    `Task: ${input.brief}`,
    ...(input.acceptance ? [`Acceptance: ${input.acceptance}`] : []),
    ...(input.files.length > 0 ? [`Owned files: ${input.files.join(", ")}`] : []),
    ...(worker.report ? [`Worker report: ${worker.report.slice(0, 1200)}`] : []),
    "Read the files in this workspace, check the acceptance criteria, and report only real blockers.",
  ].join("\n")
}

/** What the worker receives to fix a review. */
function fixBrief(findings: string, round: number): string {
  return [
    `A reviewer found problems with your work (repair ${round}).`,
    findings,
    "Fix them with the smallest correct change, run the verification commands again, and return the same JSON report.",
  ].join("\n")
}

interface AttemptPlan {
  readonly callerSessionID: string
  readonly input: DelegateInput
  readonly agent: string
  readonly model?: ModelRef
  /** The effort behind the variant, raised on each escalation. */
  readonly effort?: number
  readonly label: string
  readonly directory?: string
  readonly worktree?: WorktreeRef
  readonly taskBranch: string
  /** Whether this attempt may commit its worktree. Reviews never commit. */
  readonly commits?: boolean
  /** Session ruleset narrowing the agent's own rules. */
  readonly permissions?: readonly PermissionRule[]
}

interface AttemptOutcome {
  readonly result: DelegateResult
  /** Whether another model may retry: false after a commit failure. */
  readonly retryable: boolean
}

/** One child session: create it, prompt it, wait, and read its report. */
async function runAttempt(
  context: DelegateSessionContext,
  options: DelegateOptions,
  plan: AttemptPlan,
): Promise<AttemptOutcome> {
  let childID = ""

  try {
    const created = record(
      await context.session.create({
        parentID: plan.callerSessionID,
        agent: plan.agent,
        title: plan.label,
        ...(plan.model ? { model: plan.model } : {}),
        ...(plan.directory ? { location: { directory: plan.directory } } : {}),
        ...(plan.permissions && plan.permissions.length > 0
          ? { permissions: plan.permissions }
          : {}),
      }),
    )

    childID = stringValue(created?.id) ?? ""
    if (!childID) throw new Error("the child session has no id")

    // A child inherits its parent's location on creation, so isolation needs
    // an explicit move before the first prompt.
    if (plan.worktree) {
      await context.session.move({ sessionID: childID, directory: plan.worktree.checkout })
    }

    await context.session.prompt({ sessionID: childID, text: briefText(plan.input) })

    const outcome = await waitFor(
      context.session.wait({ sessionID: childID }),
      options.timeoutMs ?? 10 * 60_000,
      async () => {
        await context.session.interrupt({ sessionID: childID }).catch(() => {})
      },
    )
    if (outcome === "timeout") throw new Error("the subagent timed out")

    const report = lastReport(await context.session.context({ sessionID: childID }))

    if (plan.worktree && options.commit && plan.commits !== false) {
      const committed = await options.commit({
        directory: plan.worktree.checkout,
        branch: plan.taskBranch,
        message: `auto: ${plan.input.title ?? plan.input.brief.slice(0, 60)}`,
      })
      if (committed.error) {
        return {
          retryable: false,
          result: {
            sessionID: childID,
            role: plan.input.role,
            status: "failed",
            error: `could not commit the worktree: ${committed.error}`,
            worktree: plan.worktree.checkout,
            branch: committed.branch,
          },
        }
      }
      return {
        retryable: true,
        result: {
          sessionID: childID,
          role: plan.input.role,
          status: "done",
          report: report?.text,
          data: report?.data,
          worktree: plan.worktree.checkout,
          branch: committed.branch,
          committed: committed.committed,
        },
      }
    }

    return {
      retryable: true,
      result: {
        sessionID: childID,
        role: plan.input.role,
        status: "done",
        report: report?.text,
        data: report?.data,
        ...(plan.worktree ? { worktree: plan.worktree.checkout } : {}),
      },
    }
  } catch (error) {
    return {
      retryable: true,
      result: {
        sessionID: childID,
        role: plan.input.role,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        ...(plan.worktree ? { worktree: plan.worktree.checkout } : {}),
      },
    }
  }
}

/** Why a finished report still counts as a failed attempt, or undefined. */
export function reportFailure(data: unknown): string | undefined {
  const item = record(data)
  if (!item) return undefined

  if (item.status === "blocked") {
    const blockers = stringList(item.blockers)
    return `the report is blocked${blockers.length > 0 ? `: ${blockers.join("; ")}` : ""}`
  }

  const tests = record(item.tests)
  if (tests?.passed === false) {
    const command = stringValue(tests.command)
    return `tests failed${command ? ` (${command})` : ""}`
  }

  return undefined
}

/**
 * Sends another prompt to an existing child and waits for it, reusing the
 * session so the worker keeps its context and the provider cache.
 */
async function continueSession(
  context: DelegateSessionContext,
  options: DelegateOptions,
  sessionID: string,
  text: string,
): Promise<{ status: "done" | "failed"; report?: string; data?: unknown; error?: string }> {
  try {
    await context.session.prompt({ sessionID, text })
    const outcome = await waitFor(
      context.session.wait({ sessionID }),
      options.timeoutMs ?? 10 * 60_000,
      async () => {
        await context.session.interrupt({ sessionID }).catch(() => {})
      },
    )
    if (outcome === "timeout") throw new Error("the repair timed out")

    const report = lastReport(await context.session.context({ sessionID }))
    return { status: "done", report: report?.text, data: report?.data }
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

interface RepairOutcome {
  readonly result: DelegateResult
  /** Set when the review still blocks after the repair rounds. */
  readonly reason?: string
}

/**
 * Reviews a finished worker and sends the findings back to the same session,
 * at most `repairs` times. A passing review accepts the work and commits the
 * fix; an exhausted loop returns a failure so escalation can take over.
 */
async function repairAttempt(
  context: DelegateSessionContext,
  options: DelegateOptions,
  base: AttemptPlan,
  worker: DelegateResult,
): Promise<RepairOutcome> {
  const max = Math.max(0, Math.min(5, options.repairs ?? 3))
  if (max === 0 || !worker.sessionID) return { result: worker }

  const reviewerModel = options.modelFor("reviewer")
  let current = worker
  let reason: string | undefined
  let repaired = false
  let passed = false

  for (let round = 1; round <= max; round++) {
    const review = await runAttempt(context, options, {
      ...base,
      agent: options.agentFor("reviewer"),
      ...(reviewerModel ? { model: reviewerModel } : {}),
      input: { role: "reviewer", brief: reviewBrief(base.input, current), files: [], verify: [] },
      label: `${base.label} · review ${round}`,
      commits: false,
      permissions: [],
    })

    // A review that could not run is not a verdict against the worker.
    if (review.result.status !== "done") return { result: current }

    const findings = reviewFindings(review.result.data)
    if (!findings) {
      passed = true
      break
    }

    reason = findings
    const fixed = await continueSession(
      context,
      options,
      current.sessionID,
      fixBrief(findings, round),
    )
    if (fixed.status !== "done") {
      return {
        result: { ...current, status: "failed", error: fixed.error ?? "the repair failed" },
        reason: fixed.error,
      }
    }

    current = { ...current, report: fixed.report, data: fixed.data }
    repaired = true
    reason = reportFailure(current.data) ?? reason
  }

  if (!passed) {
    const why = reason ?? "no review passed"
    return {
      result: { ...current, status: "failed", error: `repairs did not fix the review: ${why}` },
      reason: why,
    }
  }

  // The first commit happened inside the attempt; a fix after it needs one more.
  if (repaired && base.worktree && options.commit) {
    const committed = await options.commit({
      directory: base.worktree.checkout,
      branch: base.taskBranch,
      message: `auto: repair ${base.label}`,
    })
    if (committed.error) {
      return {
        result: {
          ...current,
          status: "failed",
          error: `could not commit the repair: ${committed.error}`,
          worktree: base.worktree.checkout,
          branch: committed.branch,
        },
        reason: `could not commit the repair: ${committed.error}`,
      }
    }
    current = {
      ...current,
      worktree: base.worktree.checkout,
      branch: committed.branch,
      committed: committed.committed,
    }
  }

  return { result: current }
}

/**
 * Runs the task once, then walks up the ladder after each failure in a new
 * child session. The worktree is reused so the retry keeps the work already
 * done, and the brief carries only a short failure summary.
 */
async function withEscalation(
  context: DelegateSessionContext,
  options: DelegateOptions,
  base: AttemptPlan,
): Promise<AttemptOutcome> {
  const ladder = buildLadder(options.ladderFor?.(base.input.role) ?? [])
  const maxEscalations = options.maxEscalations ?? 2
  const models: string[] = []
  const tried: string[] = []
  let model = base.model
  let effort = base.effort
  let input = base.input
  let attempts = 0
  let escalations = 0

  for (;;) {
    attempts++
    if (model) models.push(modelKey(model))

    const outcome = await runAttempt(context, options, {
      ...base,
      input,
      ...(model ? { model } : {}),
      label: attempts === 1 ? base.label : `${base.label} · retry ${attempts}`,
    })
    let result: DelegateResult = { ...outcome.result, models, attempts }

    // A child that finished can still have failed: a blocked report or red
    // tests are an attempt failure even though the session went idle.
    let reason = result.status === "done" ? reportFailure(result.data) : undefined

    if (result.status === "done" && !reason && options.reviewFor?.(base.input.role)) {
      const repair = await repairAttempt(context, options, base, result)
      result = repair.result
      reason = repair.reason
    }

    if ((result.status === "done" && !reason) || !outcome.retryable) {
      return { result, retryable: outcome.retryable }
    }

    const current = model ? modelKey(model) : undefined
    if (!current) return { result, retryable: true }
    tried.push(current)

    // Off the ladder, the next rung could be weaker than what just failed.
    const next = ladder.some((entry) => entry.model === current)
      ? escalate(ladder, { tried, failures: escalations }, maxEscalations)
      : { stop: "the current model is not on the ladder" }
    if (!next.model) return { result, retryable: true }

    const parsed = parseModelRef(next.model)
    if (!parsed) return { result, retryable: true }

    // A failed attempt earns more thinking on the retry, before the model
    // itself gets stronger: the variant is cheap, the next rung is not.
    if (effort !== undefined) effort = Math.min(5, effort + 1)
    const variant = effort === undefined ? undefined : options.variantFor?.(parsed, effort)
    model = variant ? { ...parsed, variant } : parsed
    escalations++
    input = retryBrief(base.input, reason ? { ...result, error: reason } : result, attempts)
  }
}

/**
 * Runs N candidates in parallel for a read-only role and returns the winner.
 * Readers share the workspace, so the candidates cannot collide.
 */
async function runCandidates(
  context: DelegateSessionContext,
  options: DelegateOptions,
  base: AttemptPlan,
  count: number,
): Promise<AttemptOutcome> {
  const outcomes = await Promise.all(
    Array.from({ length: count }, (_, index) =>
      runAttempt(context, options, {
        ...base,
        label: `${base.label} · candidate ${index + 1}`,
      }),
    ),
  )

  const candidates = outcomes.map((outcome, index) => candidateFrom(outcome.result, index))
  const first = outcomes[0]
  if (!first) {
    return {
      retryable: true,
      result: { sessionID: "", role: base.input.role, status: "failed", error: "no candidate ran" },
    }
  }

  const selection = selectCandidate(candidates)
  if (!selection) return { result: first.result, retryable: true }

  const chosenIndex = candidates.findIndex((candidate) => candidate.id === selection.chosen.id)
  const chosen = outcomes[chosenIndex]?.result ?? first.result

  return {
    retryable: true,
    result: {
      ...chosen,
      attempts: count,
      models: base.model ? [modelKey(base.model)] : [],
      selection: {
        chosen: selection.chosen.id,
        ranked: selection.ranked.map((candidate) => candidate.id),
        reason: selection.reason,
        idea: ideaPrompt(selection),
      },
    },
  }
}

/**
 * Runs one role in a child session and returns its report. The child gets an
 * explicit agent and model, so a task never changes the model of the session
 * that spawned it. Only an `auto` conductor may delegate, and depth is capped.
 *
 * A failed attempt escalates to the next ladder rung, and a read-only role may
 * fan out into several candidates whose best report is kept.
 */
export async function delegateTask(
  context: DelegateSessionContext,
  options: DelegateOptions,
  callerSessionID: string,
  input: DelegateInput,
): Promise<DelegateResult> {
  // A writer that starts while another one runs is isolated; a lone writer
  // edits the workspace directly. The count is read and raised synchronously,
  // so two calls started in the same step cannot both see zero.
  const writer = isWriterRole(input.role)
  const counter = options.activeWriters
  const parallel = writer && (counter?.value ?? 0) > 0
  if (writer && counter) counter.value++

  try {
    return await runDelegation(context, options, callerSessionID, input, parallel)
  } finally {
    if (writer && counter) counter.value--
  }
}

async function runDelegation(
  context: DelegateSessionContext,
  options: DelegateOptions,
  callerSessionID: string,
  input: DelegateInput,
  parallel: boolean,
): Promise<DelegateResult> {
  const caller = record(await context.session.get({ sessionID: callerSessionID }))
  if (!caller) return rejected(input.role, "caller session not found")
  if (caller.agent !== "auto") {
    return rejected(input.role, "only the Auto conductor may delegate")
  }

  const depth = await sessionDepth(context, callerSessionID)
  if (depth >= (options.maxDepth ?? 2)) {
    return rejected(input.role, `delegation depth ${depth} is the maximum`)
  }

  const agent = options.agentFor(input.role)
  const effort = input.effort ?? options.effortFor?.(input.role)
  const baseModel = options.modelFor(input.role, effort)
  const location = record(caller.location)
  const directory = stringValue(location?.directory)
  const projectID = stringValue(caller.projectID)
  // A worktree needs a git checkout: outside one, isolate nothing and let the
  // task run in the workspace instead of failing on a host call it cannot serve.
  const inGit = directory === undefined || (options.gitWorkspace ?? isGitWorkspace)(directory)
  const wantsWorktree =
    (input.worktree ?? options.worktreeFor?.(input.role, parallel) ?? false) &&
    context.worktree !== undefined &&
    inGit

  const taskBranch = worktreeID(callerSessionID, input.role, `${input.title ?? ""}\n${input.brief}`)
  let worktree: WorktreeRef | undefined
  try {
    if (wantsWorktree && directory && projectID) {
      worktree = await prepareWorktree(context as WorktreeContext, {
        projectID,
        sourceDirectory: directory,
        id: taskBranch,
      })
      // Reuse the main install instead of paying for one per worktree.
      linkNodeModules(worktree.checkout, directory)
    }
  } catch (error) {
    return failure(input.role, error)
  }

  // The owned files and the requested commands become real session rules, so
  // a worker cannot edit or run outside them. Verification commands are always
  // allowed, otherwise a limited worker could not check its own work.
  const writer = isWriterRole(input.role)
  // A reviewer may run the verification commands it is given. The session
  // ruleset is layered after the agent's own (defaults -> agent -> session),
  // so it can allow exactly those without opening a general shell.
  const verifyShell = input.role === "reviewer" && input.verify.length > 0
  const commands = input.limits?.commands
    ? [...input.limits.commands, ...input.verify]
    : verifyShell
      ? [...input.verify]
      : undefined
  const limits = input.limits
    ? { ...input.limits, ...(commands ? { commands } : {}) }
    : commands
      ? { commands }
      : undefined
  const permissions = delegationPermissions({
    mayEdit: writer,
    mayShell: writer || verifyShell,
    files: ownedFiles(input.files, directory),
    ...(limits ? { limits } : {}),
  })

  const base: AttemptPlan = {
    callerSessionID,
    input,
    agent,
    ...(baseModel ? { model: baseModel } : {}),
    ...(effort === undefined ? {} : { effort }),
    label: titleOf(input),
    ...(worktree ? { worktree, directory: worktree.checkout } : directory ? { directory } : {}),
    taskBranch,
    ...(permissions.length > 0 ? { permissions } : {}),
  }

  const count = plannedCandidates(options, input.role)
  const fanOut = count > 1 && worktree === undefined

  const outcome = fanOut
    ? await runCandidates(context, options, base, count)
    : await withEscalation(context, options, base)

  // A commit failure keeps its worktree for a human; an exhausted task removes
  // it, since no branch exists to integrate.
  if (worktree && outcome.result.status !== "done" && outcome.retryable && projectID) {
    unlinkNodeModules(worktree.checkout)
    const cleanup = await cleanupWorktree(context as WorktreeContext, {
      projectID,
      directory: worktree.directory,
      keep: false,
    })
    if (cleanup === "failed") {
      return {
        ...outcome.result,
        error: `${outcome.result.error ?? "failed"} (worktree kept at ${worktree.checkout})`,
      }
    }
  }

  return outcome.result
}

/** The JSON schema of the tool input. */
export const DELEGATE_INPUT = {
  type: "object",
  properties: {
    role: { type: "string", enum: [...DELEGATE_ROLES] },
    brief: { type: "string" },
    title: { type: "string" },
    effort: { type: "number" },
    files: { type: "array", items: { type: "string" } },
    acceptance: { type: "string" },
    verify: { type: "array", items: { type: "string" } },
    worktree: { type: "boolean" },
    limits: {
      type: "object",
      properties: {
        deny: { type: "array", items: { type: "string" } },
        commands: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
  required: ["brief"],
  additionalProperties: false,
} as const

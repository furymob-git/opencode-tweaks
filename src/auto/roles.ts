import type { ModelProfile } from "./bench/types"
import { type AutoModel, type ModelNeed, modelPool, pickModel, variantFor } from "./models"
import type { AutoPolicy } from "./policy"
import type { RoutingWeights } from "./scoring"

/**
 * The parts of the host agent editor Auto uses. Declared structurally so the
 * module never imports a private path; the public editor satisfies it.
 */
export interface AutoAgent {
  id: string
  name: string
  mode: "primary" | "subagent" | "all"
  hidden: boolean
  description?: string
  system?: string
  model?: { providerID: string; id: string; variant?: string }
  permissions: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>
  steps?: number
}

export interface AutoAgentEditor {
  list(): readonly AutoAgent[]
  get(id: string): AutoAgent | undefined
  update(id: string, update: (agent: AutoAgent) => void): void
  remove(id: string): void
}

export interface AutoAgentContext {
  readonly agent: {
    transform(callback: (editor: AutoAgentEditor) => void): Promise<{ dispose(): Promise<void> }>
  }
  readonly model: {
    list(): Promise<{ data: readonly unknown[] }>
  }
}

export interface AutoAgentDefinition {
  readonly id: string
  readonly title: string
  readonly mode: "primary" | "subagent"
  readonly hidden: boolean
  readonly description: string
  readonly system: string
  readonly need: ModelNeed
  readonly steps: number
  readonly template: readonly string[]
  readonly deny: readonly string[]
}

const ENV_DENY = { action: "read", resource: "*.env*", effect: "deny" as const }
const EXTERNAL_DENY = { action: "external_directory", resource: "*", effect: "deny" as const }

/**
 * The roster is fixed: one conductor and five roles with stable prompts and
 * permissions. The team composition changes per task, not these definitions.
 * Every prompt is static so the cached prefix never moves.
 */
export const AUTO_AGENTS: readonly AutoAgentDefinition[] = [
  {
    id: "auto",
    title: "Auto",
    mode: "primary",
    hidden: false,
    description: "Sizes the task: works alone on small ones, plans and runs a team on large ones.",
    system:
      'You are Auto, the conductor. Work like a person with a team on call: size the task before acting. A small task (one file, a clear fix, a quick answer) you do yourself in the workspace with your own tools, then verify it and finish: no plan, no subagent, no worktree. A medium task (a few files, one coherent change) you delegate to one worker with owned files, acceptance criteria and verification commands, then review the result. A large task (many files, independent parts, real risk) you plan: use auto_delegate with role "planner", store its graph with auto_plan (the tool validates it and returns the waves), run the waves with auto_delegate (workers in parallel where the plan allows), passing each task\'s effort so a hard task gets more thinking and its verification commands to a review so the reviewer can run them, review and repair, then integrate the branches with auto_integrate. Never hire for work you can finish yourself in a few steps, and never do alone what would overflow your context. Keep your context small on big tasks: point to paths instead of pasting files. Finish with a short report: what changed, tests, cost and anything blocked.',
    need: {
      tools: true,
      context: 64_000,
      // On a delegation-heavy turn the conductor keeps its own context small.
      contextTarget: 200_000,
      skills: { reasoning: 0.6, instruction: 0.5, agentic: 0.4, tools: 0.4 },
    },
    steps: 32,
    template: ["build", "plan"],
    // The native subagent tool would bypass the team's routing and limits.
    deny: ["subagent"],
  },
  {
    id: "auto-scout",
    title: "Auto Scout",
    mode: "subagent",
    hidden: false,
    description: "Maps the repository and returns a compact context pack.",
    system:
      'You are the Auto scout. Map the repository for one question: the files, symbols, commands and tests that matter. Return a compact JSON pack: {"files":[{"path":"...","why":"...","symbols":["..."],"excerpts":[{"range":"10-40","text":"..."}]}],"notes":["..."],"commands":{"test":"...","typecheck":"..."}}. Never edit files. Prefer grep and glob over reading whole files, and stay inside the token budget.',
    need: {
      tools: true,
      context: 64_000,
      // Mapping a repository reads the most.
      contextTarget: 400_000,
      skills: { agentic: 0.5, instruction: 0.5, tools: 0.5, coding: 0.2 },
    },
    steps: 12,
    template: ["explore", "general"],
    deny: ["edit", "write", "patch", "bash", "shell", "subagent"],
  },
  {
    id: "auto-planner",
    title: "Auto Planner",
    mode: "subagent",
    hidden: false,
    description: "Turns a goal and a context pack into a verifiable task graph.",
    system:
      'You are the Auto planner. Given a goal and a context pack, return only strict JSON: {"goal":"...","size":"small|medium|large","needsPlan":true,"tasks":[{"id":"t1","title":"...","kind":"research|edit|verify|review","files":["src/a.ts"],"deps":[],"role":"worker","acceptance":"...","verify":["npm test -- a.test.ts"],"isolation":"worktree","effort":2}]}. Assign every file to one task, add dependencies when two tasks touch the same file, keep only tasks that can be verified, and put the verification commands of a review task in its verify list so the reviewer can run them. Set effort 0..5 from the difficulty of the task itself, not the role: a mechanical rename is 1, a subtle cross-file fix is 4. No prose outside the JSON.',
    need: {
      context: 24_000,
      // A planner reads a compact pack, not the repository.
      contextTarget: 200_000,
      skills: { reasoning: 0.8, instruction: 0.6, knowledge: 0.4 },
    },
    steps: 4,
    template: ["plan", "general"],
    deny: ["edit", "write", "patch", "bash", "shell", "subagent"],
  },
  {
    id: "auto-worker",
    title: "Auto Worker",
    mode: "subagent",
    hidden: false,
    description: "Implements one isolated task and runs its checks.",
    system:
      'You are the Auto worker. Implement exactly one task in your worktree. Read the brief and the relevant files, make the smallest correct change, and run the verification commands. Never touch files outside the task\'s ownership and never spawn another agent. Return only JSON: {"status":"done|blocked","summary":"...","files":["..."],"tests":{"command":"...","passed":true},"blockers":["..."]}.',
    need: {
      tools: true,
      context: 64_000,
      // A worker holds a whole task: many files, diffs and test output.
      contextTarget: 400_000,
      skills: { coding: 0.8, agentic: 0.6, tools: 0.5, instruction: 0.2 },
    },
    steps: 40,
    template: ["general", "build"],
    deny: ["subagent"],
  },
  {
    id: "auto-reviewer",
    title: "Auto Reviewer",
    mode: "subagent",
    hidden: false,
    description: "Reviews one diff against its acceptance criteria.",
    system:
      'You are the Auto reviewer. Review one diff against its acceptance criteria. Look for bugs, security issues, dead code and scope creep. Do not edit files. When the brief gives verification commands, run them and report their real output before judging; otherwise say the tests were not run. Return only JSON: {"verdict":"pass|fail","findings":[{"file":"...","line":1,"severity":"blocker|major|minor","issue":"...","fix":"..."}],"tests":"..."}. Never restate these instructions. Be specific and short.',
    need: {
      tools: true,
      context: 64_000,
      contextTarget: 300_000,
      skills: { reasoning: 0.7, coding: 0.6, instruction: 0.5 },
    },
    steps: 20,
    template: ["oracle", "general"],
    deny: ["edit", "write", "patch", "bash", "shell", "subagent"],
  },
  {
    id: "auto-integrator",
    title: "Auto Integrator",
    mode: "subagent",
    hidden: false,
    description: "Merges finished branches and runs the combined checks.",
    system:
      'You are the Auto integrator. Merge one branch at a time into the integration worktree. Rebase first, run the affected checks, and resolve only the conflicts you understand. Regenerate lockfiles with the package manager, never by hand. Return only JSON: {"status":"merged|conflict|failed","merged":["..."],"conflicts":["..."],"files":["..."],"tests":"..."}. Never push.',
    need: {
      tools: true,
      context: 48_000,
      contextTarget: 300_000,
      skills: { coding: 0.6, agentic: 0.5, tools: 0.4, reasoning: 0.3 },
    },
    steps: 24,
    template: ["build", "general"],
    deny: ["subagent"],
  },
]

function cloneData(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(cloneData)

  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    copy[key] = typeof entry === "function" ? entry : cloneData(entry)
  }
  return copy
}

function templateFor(
  editor: AutoAgentEditor,
  definition: AutoAgentDefinition,
): AutoAgent | undefined {
  for (const id of definition.template) {
    const found = editor.get(id)
    if (found) return found
  }
  const list = editor.list().filter((agent) => !agent.id.startsWith("auto"))
  return (
    list.find((agent) => agent.mode === definition.mode) ??
    list.find((agent) => agent.mode === "all") ??
    list[0]
  )
}

function permissionsFor(definition: AutoAgentDefinition): AutoAgent["permissions"] {
  return [
    { action: "*", resource: "*", effect: "allow" },
    EXTERNAL_DENY,
    ENV_DENY,
    ...definition.deny.map((action) => ({
      action,
      resource: "*",
      effect: "deny" as const,
    })),
  ]
}

/** The model chosen for each role this configuration. */
export type AutoTeam = ReadonlyMap<string, AutoModel | undefined>

/** Data the router may use beyond the catalog and the profile. */
export interface TeamRouting {
  readonly profiles?: ReadonlyMap<string, ModelProfile>
  readonly speed?: Readonly<Record<string, number>>
  readonly weights?: RoutingWeights
  readonly variantRouting?: boolean
  readonly now?: number
}

/** Builds routing data from a freshly listed pool. */
export type RoutingFor = (pool: readonly AutoModel[]) => TeamRouting | undefined

/** The models the user left enabled in the pool and provider lists. */
export function allowedModels(models: readonly AutoModel[], policy: AutoPolicy): AutoModel[] {
  return models.filter(
    (model) =>
      policy.modelPool[`${model.providerID}/${model.id}`] !== false &&
      policy.providers[model.providerID] !== false,
  )
}

/** Picks one model per role from the pool, under the profile's hard filters. */
export function resolveTeam(
  models: readonly AutoModel[],
  policy: AutoPolicy,
  routing?: TeamRouting,
): AutoTeam {
  const allowed = allowedModels(models, policy).map((model) => `${model.providerID}/${model.id}`)
  const scoring = routing
    ? {
        ...(routing.profiles === undefined ? {} : { profiles: routing.profiles }),
        ...(routing.speed === undefined ? {} : { speed: routing.speed }),
        ...(routing.weights === undefined ? {} : { weights: routing.weights }),
        ...(routing.now === undefined ? {} : { now: routing.now }),
      }
    : undefined

  const team = new Map<string, AutoModel | undefined>()
  for (const definition of AUTO_AGENTS) {
    team.set(
      definition.id,
      pickModel(models, definition.need, {
        profile: policy.profile,
        allowed,
        ...(scoring ? { scoring } : {}),
      }),
    )
  }
  return team
}

function upsert(
  editor: AutoAgentEditor,
  definition: AutoAgentDefinition,
  model: AutoModel | undefined,
  hidden: boolean,
  clearModel = false,
  variant?: string,
): void {
  editor.update(definition.id, (agent) => {
    if (!agent) return

    const template = templateFor(editor, definition)
    if (template) Object.assign(agent, cloneData(template))

    agent.id = definition.id
    agent.name = definition.title
    agent.mode = definition.mode
    agent.hidden = hidden
    agent.description = definition.description
    agent.system = definition.system
    agent.permissions = permissionsFor(definition)
    agent.steps = definition.steps
    if (model) {
      agent.model = {
        providerID: model.providerID,
        id: model.id,
        ...(variant ? { variant } : {}),
      }
    } else if (clearModel) {
      agent.model = undefined
    }
  })
}

/** Writes the team into the editor, or removes it when Auto is off. */
export function applyTeam(
  editor: AutoAgentEditor,
  team: AutoTeam,
  enabled: boolean,
  conductor: "auto" | "manual" = "auto",
  variantRouting = false,
): void {
  for (const definition of AUTO_AGENTS) {
    if (!enabled) {
      editor.remove(definition.id)
      continue
    }
    // Manual keeps the user's own /model choice: the conductor gets no model
    // and a previously assigned one is cleared. The roles stay routed.
    const manual = definition.id === "auto" && conductor === "manual"
    const model = manual ? undefined : team.get(definition.id)
    const variant = model ? variantFor(model, definition.need, variantRouting) : undefined
    upsert(editor, definition, model, definition.hidden, manual, variant)
  }
}

/**
 * The subagent roles exist in every plugin instance, hidden. A worker session
 * moved into a worktree is served by that location's instance, which never
 * receives the TUI settings; without this baseline it would fail with
 * "Agent not found". The configured team later makes them visible and gives
 * them a model, and this baseline assigns none so a child keeps the explicit
 * model its parent routed.
 */
export function applyBaseline(editor: AutoAgentEditor): void {
  for (const definition of AUTO_AGENTS) {
    if (definition.mode !== "subagent") continue
    upsert(editor, definition, undefined, true)
  }
}

export interface AutoAgents {
  /** Applies a policy to the host registry. Serialized, last call wins. */
  apply(policy: AutoPolicy, routingFor?: RoutingFor): Promise<void>
  /** The model chosen per role by the last applied policy. */
  team(): AutoTeam
  /** The whole catalog of the last apply, before any filter. */
  models(): readonly AutoModel[]
  dispose(): Promise<void>
}

/** Owns the agent registration and keeps it in sync with the policy. */
export function startAutoAgents(context: AutoAgentContext): AutoAgents {
  let registration: { dispose(): Promise<void> } | undefined
  let team: AutoTeam = new Map()
  let pool: readonly AutoModel[] = []
  let pending: Promise<void> = Promise.resolve()

  // Registered once per instance, before any configured team.
  const baseline = context.agent.transform((editor) => applyBaseline(editor))

  async function applyNow(policy: AutoPolicy, routingFor?: RoutingFor): Promise<void> {
    await registration?.dispose()
    registration = undefined

    const listed = await context.model.list()
    pool = modelPool(listed.data)
    const routing = routingFor?.(pool)
    team = resolveTeam(pool, policy, routing)

    registration = await context.agent.transform((editor) => {
      applyTeam(
        editor,
        team,
        policy.enabled,
        policy.conductorModel,
        routing?.variantRouting ?? false,
      )
    })
  }

  return {
    apply(policy, routingFor) {
      pending = pending.then(() => applyNow(policy, routingFor)).catch(() => {})
      return pending
    },
    team: () => team,
    models: () => pool,
    async dispose() {
      await registration?.dispose()
      registration = undefined
      await (await baseline).dispose()
    },
  }
}

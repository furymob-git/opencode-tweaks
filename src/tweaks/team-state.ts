import { formatElapsed } from "../progress/plan"

/** One session of an Auto family, narrowed to what the team views read. */
export interface TeamSession {
  readonly id: string
  readonly parentID?: string
  readonly agent?: string
  readonly title?: string
  readonly model?: { providerID: string; id: string; variant?: string }
  readonly created: number
  readonly busy?: number
  readonly cost: number
  readonly tokens: {
    readonly input: number
    readonly output: number
    readonly cacheRead: number
    readonly cacheWrite: number
  }
}

export type TeamStatus = "idle" | "running"

export interface TeamNode extends TeamSession {
  readonly depth: number
  readonly status: TeamStatus
}

export interface TeamCounts {
  readonly running: number
  readonly idle: number
  readonly total: number
}

export interface TeamSummary {
  readonly running: number
  readonly idle: number
  readonly total: number
  readonly cost: number
  readonly elapsed: string
}

export type PeekKind = "user" | "text" | "tool"

/** One line of a subagent's conversation preview. */
export interface PeekLine {
  readonly kind: PeekKind
  readonly label: string
  readonly status?: string
}

const MAX_PREVIEW = 160

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/** Reads a host session record, or undefined when it has no ID. */
export function toTeamSession(value: unknown): TeamSession | undefined {
  const item = record(value)
  const id = stringValue(item?.id)
  if (!item || !id) return undefined

  const time = record(item.time)
  const model = record(item.model)
  const tokens = record(item.tokens)
  const cache = record(tokens?.cache)

  return {
    id,
    parentID: stringValue(item.parentID),
    agent: stringValue(item.agent),
    title: stringValue(item.title),
    model: model
      ? {
          providerID: stringValue(model.providerID) ?? "",
          id: stringValue(model.id) ?? "",
          variant: stringValue(model.variant),
        }
      : undefined,
    created: numberValue(time?.created) ?? 0,
    busy: numberValue(time?.busy),
    cost: numberValue(item.cost) ?? 0,
    tokens: {
      input: numberValue(tokens?.input) ?? 0,
      output: numberValue(tokens?.output) ?? 0,
      cacheRead: numberValue(cache?.read) ?? 0,
      cacheWrite: numberValue(cache?.write) ?? 0,
    },
  }
}

/** Parses a host session list, dropping entries without an ID. */
export function readTeam(values: readonly unknown[]): TeamSession[] {
  return values
    .map(toTeamSession)
    .filter((session): session is TeamSession => session !== undefined)
}

/**
 * The root session and every descendant, breadth first. A session from another
 * family is never included, so the team views only ever show Auto's own work.
 */
export function teamFamily(
  sessions: readonly TeamSession[],
  rootID: string,
  statusOf: (id: string) => TeamStatus,
): TeamNode[] {
  const root = sessions.find((session) => session.id === rootID)
  if (!root) return []

  const children = new Map<string, TeamSession[]>()
  for (const session of sessions) {
    if (!session.parentID) continue
    const list = children.get(session.parentID) ?? []
    list.push(session)
    children.set(session.parentID, list)
  }

  const nodes: TeamNode[] = []
  const seen = new Set<string>()
  const queue: Array<{ session: TeamSession; depth: number }> = [{ session: root, depth: 0 }]

  while (queue.length > 0) {
    const next = queue.shift()
    if (!next || seen.has(next.session.id)) continue
    seen.add(next.session.id)
    nodes.push({ ...next.session, depth: next.depth, status: statusOf(next.session.id) })

    for (const child of children.get(next.session.id) ?? []) {
      queue.push({ session: child, depth: next.depth + 1 })
    }
  }

  return nodes
}

/** The subagents alone, running first, then in creation order. */
export function teamRows(nodes: readonly TeamNode[]): TeamNode[] {
  return nodes
    .filter((node) => node.depth > 0)
    .sort((a, b) =>
      a.status === b.status ? a.created - b.created : a.status === "running" ? -1 : 1,
    )
}

/**
 * Frames of the running marker: a half circle turning clockwise. No filled
 * dot in the loop, so the rotation stays continuous. Every glyph is a plain
 * geometric shape, so it renders in any terminal font; the inactive marker
 * stays `○`.
 */
export const SPINNER = ["◐", "◓", "◑", "◒"] as const

/** One spinner frame, wrapping in both directions. */
export function spinnerFrame(tick: number): string {
  const index = ((Math.round(tick) % SPINNER.length) + SPINNER.length) % SPINNER.length
  return SPINNER[index] ?? SPINNER[0]
}

/** Several subagents of the same role collapsed into one line. */
export interface TeamGroup {
  /** The agent ID, such as `auto-worker`. */
  readonly id: string
  readonly role: string
  readonly rows: readonly TeamNode[]
  readonly running: number
  /** The one model (and variant) every row shares, when they all do. */
  readonly model?: { providerID: string; id: string; variant?: string }
}

/** Rows grouped by agent, in first-seen order, so six workers read as one. */
export function teamGroups(rows: readonly TeamNode[]): TeamGroup[] {
  const groups = new Map<string, TeamNode[]>()
  for (const row of rows) {
    const id = row.agent ?? "agent"
    groups.set(id, [...(groups.get(id) ?? []), row])
  }

  return [...groups].map(([id, list]) => {
    const refs = new Set(
      list.flatMap((row) =>
        row.model ? [`${row.model.providerID}/${row.model.id}#${row.model.variant ?? ""}`] : [],
      ),
    )
    const shared = refs.size === 1 ? list.find((row) => row.model)?.model : undefined

    return {
      id,
      role: roleOf(id),
      rows: list,
      running: list.filter((row) => row.status === "running").length,
      ...(shared ? { model: shared } : {}),
    }
  })
}

/** `worker` -> `Worker`: a role is a name, shown capitalized. */
export function titleRole(role: string): string {
  const first = role[0]
  return first === undefined ? role : `${first.toUpperCase()}${role.slice(1)}`
}

/** `default` is not a variant: it is the provider's own setting. */
export function variantOf(model: { readonly variant?: string } | undefined): string | undefined {
  const variant = model?.variant?.trim()
  return !variant || variant === "default" ? undefined : variant
}

/** A model name that fits a narrow column, keeping the start readable. */
export function compactModelName(name: string, max = 14): string {
  const flat = name.replace(/\s+/g, " ").trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, Math.max(1, max - 1))}…`
}

/** Release and access words that say nothing about which model it is. */
const NOISE_WORDS = new Set([
  "free",
  "preview",
  "latest",
  "experimental",
  "exp",
  "beta",
  "alpha",
  "rc",
  "instruct",
  "chat",
  "base",
  "it",
])

/**
 * The model name without release and access noise: `SubQ Savant 1.4 Free`
 * reads `SubQ Savant 1.4`, and a parenthesized tag is dropped. A name made
 * only of noise keeps its words.
 */
export function cleanModelName(name: string): string {
  const words = name
    .replace(/\([^)]*\)/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0)
  const kept = words.filter(
    (word) => !NOISE_WORDS.has(word.toLowerCase().replace(/[^a-z0-9]/gi, "")),
  )
  const result = (kept.length > 0 ? kept : words).join(" ").trim()
  return result.length > 0 ? result : name.trim()
}

/**
 * Display names for the models on screen: cleaned, unless two of them would
 * then read the same, in which case both keep their full name so the rows stay
 * distinguishable.
 */
export function displayNames(
  models: readonly { providerID: string; id: string }[],
  names: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const refs = [...new Set(models.map((model) => `${model.providerID}/${model.id}`))]
  const full = new Map(refs.map((ref) => [ref, names.get(ref) ?? ref.split("/")[1] ?? ref]))
  const cleaned = new Map(refs.map((ref) => [ref, cleanModelName(full.get(ref) ?? ref)]))

  const counts = new Map<string, number>()
  for (const value of cleaned.values()) counts.set(value, (counts.get(value) ?? 0) + 1)

  return new Map(
    refs.map((ref) => {
      const clean = cleaned.get(ref) ?? ref
      return [ref, (counts.get(clean) ?? 0) > 1 ? (full.get(ref) ?? clean) : clean]
    }),
  )
}

/** A task title without its role prefix, short enough for the row's right side. */
export function shortTitle(title: string | undefined, max = 12): string | undefined {
  const flat = title
    ?.replace(/^[a-z-]+:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
  if (!flat) return undefined
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(1, max - 1))}…`
}

/** A rendered line: a configured role, with its sessions when it has any. */
export interface TeamLine {
  readonly id: string
  readonly role: string
  readonly group?: TeamGroup
  readonly model?: { providerID: string; id: string; variant?: string }
}

/**
 * The roster and the live groups merged: every configured role appears once,
 * in team order, with its sessions when it has any, and a group missing from
 * the roster is appended. Unused roles stay listed as idle instead of
 * disappearing until their first subagent.
 */
export function teamLines(roster: readonly TeamRole[], groups: readonly TeamGroup[]): TeamLine[] {
  const remaining = new Map(groups.map((group) => [group.id, group]))
  const lines: TeamLine[] = []

  for (const role of roster) {
    const group = remaining.get(role.id)
    remaining.delete(role.id)
    lines.push({
      id: role.id,
      role: role.role,
      ...(group ? { group } : {}),
      ...(role.model ? { model: role.model } : {}),
    })
  }
  for (const group of remaining.values()) {
    lines.push({ id: group.id, role: group.role, group })
  }
  return lines
}

export function teamCounts(nodes: readonly TeamNode[]): TeamCounts {
  const rows = teamRows(nodes)
  const running = rows.filter((row) => row.status === "running").length
  return { running, idle: rows.length - running, total: rows.length }
}

/** The compact header line of the sidebar module. */
export function teamSummary(nodes: readonly TeamNode[], now: number): TeamSummary {
  const counts = teamCounts(nodes)
  const root = nodes.find((node) => node.depth === 0)
  const rows = teamRows(nodes)
  const cost = rows.reduce((total, row) => total + row.cost, 0)
  const startedAt = root?.busy ?? root?.created ?? now

  return {
    ...counts,
    cost,
    elapsed: formatElapsed(Math.max(0, now - startedAt)),
  }
}

/** `auto-worker` becomes `worker`; the conductor stays `conductor`. */
export function roleOf(agent: string | undefined): string {
  if (!agent) return "agent"
  if (agent === "auto") return "conductor"
  if (agent.startsWith("auto-")) return agent.slice(5)
  return agent
}

/** The order the roster is shown in, conductor aside. */
const ROLE_ORDER = ["auto-scout", "auto-planner", "auto-worker", "auto-reviewer", "auto-integrator"]

export interface TeamRole {
  readonly id: string
  readonly role: string
  readonly model?: { providerID: string; id: string; variant?: string }
}

/** The Auto role agents with their routed models, in team order. */
export function teamRoster(
  agents: readonly {
    id: string
    model?: { providerID: string; id: string; variant?: string }
  }[],
): TeamRole[] {
  const rank = (id: string) => {
    const index = ROLE_ORDER.indexOf(id)
    return index < 0 ? ROLE_ORDER.length : index
  }

  return agents
    .filter((agent) => agent.id.startsWith("auto-"))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
    .map((agent) => ({
      id: agent.id,
      role: roleOf(agent.id),
      ...(agent.model ? { model: agent.model } : {}),
    }))
}

/**
 * Whether the composer currently sits on Auto, before any message is sent.
 *
 * A known composer agent decides on its own: Build using the same model Auto
 * routed is still Build. The live model comparison is only a fallback for when
 * no agent is known yet, and a session already on Auto counts even if the user
 * overrode its model afterwards.
 */
export function isAutoActive(input: {
  readonly sessionAgent?: string
  readonly live?: { readonly providerID: string; readonly modelID: string }
  readonly agents?: readonly {
    id: string
    model?: { providerID: string; id: string }
  }[]
}): boolean {
  if (input.sessionAgent !== undefined) return input.sessionAgent === "auto"

  const live = input.live
  const routed = input.agents?.find((agent) => agent.id === "auto")?.model
  return (
    live !== undefined &&
    routed !== undefined &&
    routed.providerID === live.providerID &&
    routed.id === live.modelID
  )
}

/** A model reference without its provider, shortened for a narrow column. */
export function shortModel(
  model: { providerID?: string; id?: string; variant?: string } | undefined,
  max = 24,
): string {
  if (!model?.id) return "-"
  const name = model.variant ? `${model.id}#${model.variant}` : model.id
  return name.length > max ? `${name.slice(0, Math.max(1, max - 1))}…` : name
}

function squeeze(text: string, max = MAX_PREVIEW): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 1))}…` : flat
}

/**
 * The last lines of a subagent conversation: its brief, its replies and its
 * tool calls with their state. Long text is flattened so one message stays one
 * line and the panel never grows without bound.
 */
export function peekLines(messages: readonly unknown[], limit = 12): PeekLine[] {
  const lines: PeekLine[] = []

  for (const message of messages) {
    const info = record(message)
    if (!info) continue

    const role = info.type === "user" ? "user" : "assistant"
    const content = info.content
    if (!Array.isArray(content)) continue

    for (const part of content) {
      const item = record(part)
      if (!item) continue

      if (item.type === "text") {
        const text = stringValue(item.text)
        if (!text?.trim()) continue
        lines.push({ kind: role === "user" ? "user" : "text", label: squeeze(text) })
      } else if (item.type === "tool") {
        const state = record(item.state)
        lines.push({
          kind: "tool",
          label: stringValue(item.name) ?? "tool",
          status: stringValue(state?.status),
        })
      }
    }
  }

  return lines.slice(-Math.max(1, limit))
}

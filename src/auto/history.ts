/** The fields of a session that decide whether Auto owns it. */
export interface HistorySession {
  readonly id: string
  readonly parentID?: string
  readonly agent?: string
  readonly created: number
  readonly busy?: number
  readonly idle?: number
}

/** What to do with a finished subagent session. Deleting is deliberately absent. */
export type HistoryAction = "keep" | "archive"

export function historyAction(value: unknown): HistoryAction {
  return value === "keep" ? "keep" : "archive"
}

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

/** Reads the fields from a host session record, ignoring everything else. */
export function toHistorySession(value: unknown): HistorySession | undefined {
  const item = record(value)
  const id = stringValue(item?.id)
  if (!item || !id) return undefined

  const time = record(item.time)
  return {
    id,
    parentID: stringValue(item.parentID),
    agent: stringValue(item.agent),
    created: numberValue(time?.created) ?? 0,
    busy: numberValue(time?.busy),
    idle: numberValue(time?.idle),
  }
}

/**
 * The highest loaded ancestor of a session. A parent that is not loaded stops
 * the walk, and a cycle stops it too, so the caller always gets a stable key.
 */
export function rootOf(
  sessions: ReadonlyMap<string, HistorySession>,
  id: string,
): string | undefined {
  let current = sessions.get(id)
  let last: string | undefined
  const seen = new Set<string>()

  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    last = current.id
    current = current.parentID ? sessions.get(current.parentID) : undefined
  }

  return last
}

export interface HistoryOwner {
  /** The Auto root session that owns the child. */
  readonly root: string
}

/**
 * Whether a session is a subagent of an Auto turn. Only descendants of an
 * `auto` root qualify: the root itself and every session outside its family
 * are never returned, so a main session can never be archived.
 */
export function autoOwner(
  sessions: readonly HistorySession[],
  id: string,
): HistoryOwner | undefined {
  const map = new Map(sessions.map((session) => [session.id, session]))
  if (!map.has(id)) return undefined

  const rootID = rootOf(map, id)
  if (rootID === undefined || rootID === id) return undefined

  return map.get(rootID)?.agent === "auto" ? { root: rootID } : undefined
}

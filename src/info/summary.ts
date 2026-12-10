import type { MessageTokens } from "../usage/messages"
import { usageTokens } from "../usage/tokens"

export interface ProjectSession {
  readonly id: string
  readonly location?: { readonly directory?: string }
  readonly tokens?: MessageTokens
  readonly cost?: number
  readonly time?: { readonly updated?: number }
}

export interface ProjectSummary {
  readonly sessions: number
  readonly running: number
  readonly tokens: number
  readonly cost: number
  readonly lastUpdated?: number
}

export interface PortableSummaryInput {
  readonly entry: {
    readonly size: number
    readonly locked?: boolean
    readonly status: "ok" | "invalid"
  }
}

export interface PortableSummary {
  readonly files: number
  readonly locked: number
  readonly invalid: number
  readonly size: number
}

function normalizePath(value: string, caseInsensitive: boolean): string {
  const normalized = value.trim().replace(/\\/g, "/").replace(/\/+$/, "")
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

/** Compares workspace roots, including the slash and case differences Windows allows. */
export function sameWorkspace(
  left: string | undefined,
  right: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!left || !right) return false
  return normalizePath(left, platform === "win32") === normalizePath(right, platform === "win32")
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

/** Totals for the sessions that live in one workspace. */
export function summarizeProject(
  sessions: readonly ProjectSession[],
  directory: string,
  isRunning: (sessionID: string) => boolean,
  platform: NodeJS.Platform = process.platform,
): ProjectSummary {
  let count = 0
  let running = 0
  let tokens = 0
  let cost = 0
  let lastUpdated: number | undefined

  for (const session of sessions) {
    if (!sameWorkspace(session.location?.directory, directory, platform)) continue

    count += 1
    try {
      if (isRunning(session.id)) running += 1
    } catch {
      // A session the client has not synced yet simply cannot be running here.
    }

    tokens += session.tokens ? usageTokens(session.tokens, "all") : 0
    cost += finite(session.cost)

    const updated = session.time?.updated
    if (typeof updated === "number" && Number.isFinite(updated)) {
      lastUpdated = lastUpdated === undefined ? updated : Math.max(lastUpdated, updated)
    }
  }

  return { sessions: count, running, tokens, cost, lastUpdated }
}

export function portableSummary(rows: readonly PortableSummaryInput[]): PortableSummary {
  let locked = 0
  let invalid = 0
  let size = 0

  for (const row of rows) {
    if (row.entry.locked) locked += 1
    if (row.entry.status === "invalid") invalid += 1
    size += finite(row.entry.size)
  }

  return { files: rows.length, locked, invalid, size }
}

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
})

export function formatCompact(value: number): string {
  return compact.format(Math.max(0, value))
}

export function formatBytes(value: number): string {
  const bytes = Math.max(0, value)
  if (bytes < 1024) return `${Math.round(bytes)} B`

  const units = ["KB", "MB", "GB", "TB"] as const
  const exponent = Math.min(units.length, Math.floor(Math.log(bytes) / Math.log(1024)))
  const amount = bytes / 1024 ** exponent
  const digits = amount >= 10 ? 0 : 1
  return `${amount.toFixed(digits)} ${units[exponent - 1]}`
}

export function formatTimestamp(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "-"
  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

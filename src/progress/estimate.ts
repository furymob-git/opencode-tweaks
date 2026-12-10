import type { ProgressSummary } from "./plan"

/** A completion percentage from the hidden link that prefixes a reply. */
export interface Estimate {
  readonly percent: number
  readonly messageID?: string
  readonly createdAt?: number
}

export interface EstimateOptions {
  readonly messages: readonly unknown[]
  readonly startedAt?: number
  readonly boundary?: string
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

function messageCreated(message: Record<string, unknown>): number | undefined {
  const time = record(message.time)
  return time ? numberValue(time.created) : undefined
}

const HIDDEN_LINK = /^\[\u200B\]\(\u200B\s*(?:"(\d{1,3})"|'(\d{1,3})'|\((\d{1,3})\))\)$/

/**
 * The percentage in the hidden link that prefixes a visible reply or a
 * reasoning step. The link needs a non-empty body after its line, so a
 * link-only visible message never drives the strip. A partial first line is
 * ignored while streaming.
 */
export function parseEstimate(text: string): number | undefined {
  const start = text.trimStart()
  if (start.length === 0) return undefined

  const newline = start.search(/\r?\n/)
  if (newline < 0) return undefined

  const line = start.slice(0, newline).trim()
  const body = start.slice(newline + 1).trim()
  if (body.length === 0) return undefined

  const match = HIDDEN_LINK.exec(line)
  if (!match) return undefined

  const percent = Number(match[1] ?? match[2] ?? match[3])
  return Number.isInteger(percent) && percent >= 0 && percent <= 100 ? percent : undefined
}

/**
 * The last hidden link written in the current turn, before the revert
 * boundary. Reasoning steps carry markers too, so a long tool run updates the
 * strip between replies; reasoning is hidden, so those markers stay invisible.
 * A quoted example further down a part never counts, and a marker from an
 * earlier turn is ignored so a finished bar cannot bleed into the next turn.
 */
export function readEstimate(options: EstimateOptions): Estimate | undefined {
  let end = options.messages.length
  if (options.boundary) {
    const index = options.messages.findIndex(
      (message) => stringValue(record(message)?.id) === options.boundary,
    )
    if (index >= 0) end = index
  }

  const started = numberValue(options.startedAt)
  let latest: Estimate | undefined

  for (let index = 0; index < end; index++) {
    const message = record(options.messages[index])
    if (message?.type !== "assistant") continue

    const created = messageCreated(message)
    if (started !== undefined && created !== undefined && created < started) continue

    const content = message.content
    if (!Array.isArray(content)) continue

    for (const part of content) {
      const item = record(part)
      // The hidden link prefixes the visible answer or the reasoning step.
      // Quotes and examples elsewhere never count.
      if (item?.type !== "text" && item?.type !== "reasoning") continue

      const text = stringValue(item.text)
      if (text === undefined) continue

      const percent = parseEstimate(text)
      if (percent === undefined) continue

      latest = { percent, messageID: stringValue(message.id), createdAt: created }
    }
  }

  return latest
}

/**
 * The percentage as the strip summary, in the same shape a todo plan uses.
 * `complete` marks a successful turn end, which fills the bar even when the
 * model's last estimate stayed below 100. A completed turn has no count: the
 * turn finished it, not the model.
 */
export function estimateSummary(estimate: Estimate, complete = false): ProgressSummary {
  const done = complete || estimate.percent >= 100
  return {
    source: "estimate",
    fraction: done ? 1 : estimate.percent / 100,
    complete: done,
    count: done ? undefined : `${estimate.percent}%`,
  }
}

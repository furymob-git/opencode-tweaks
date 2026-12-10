import type { ProgressSummary } from "./plan"

/** A completion percentage the model wrote at the start of a step. */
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

function partCompleted(part: Record<string, unknown>): boolean {
  const time = record(part.time)
  return time ? numberValue(time.completed) !== undefined : false
}

const MARKER = /^(?:%\s*(\d{1,3})|(\d{1,3})%)$/

/**
 * The percentage on the first line of a text or reasoning part. A partial
 * first line is ignored while streaming, so `%6` never shows as 6 before the
 * model finishes writing `%67`.
 */
export function parseEstimate(text: string, complete: boolean): number | undefined {
  const start = text.trimStart()
  if (start.length === 0) return undefined

  const newline = start.search(/\r?\n/)
  if (newline < 0 && !complete) return undefined

  const line = (newline < 0 ? start : start.slice(0, newline)).trim()
  const match = MARKER.exec(line)
  if (!match) return undefined

  const percent = Number(match[1] ?? match[2])
  return Number.isInteger(percent) && percent >= 0 && percent <= 100 ? percent : undefined
}

/**
 * The last percentage written in the current turn, before the revert
 * boundary. A marker from an earlier turn is ignored so a finished bar cannot
 * bleed into the next turn.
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

    const messageComplete = record(message.time)?.completed !== undefined
    for (const part of content) {
      const item = record(part)
      // Reasoning models often put the marker in their thinking block; both
      // kinds of part carry the same first-line contract.
      if (item?.type !== "text" && item?.type !== "reasoning") continue

      const text = stringValue(item.text)
      if (text === undefined) continue

      const percent = parseEstimate(text, messageComplete || partCompleted(item))
      if (percent === undefined) continue

      latest = { percent, messageID: stringValue(message.id), createdAt: created }
    }
  }

  return latest
}

/** The percentage as the strip summary, in the same shape a todo plan uses. */
export function estimateSummary(estimate: Estimate): ProgressSummary {
  return {
    source: "estimate",
    fraction: estimate.percent / 100,
    complete: estimate.percent >= 100,
    count: `${estimate.percent}%`,
  }
}

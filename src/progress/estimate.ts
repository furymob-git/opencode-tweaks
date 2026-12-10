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

const HIDDEN_LINK = /^\[\u200B\]\(\u200B\s*(?:"(\d{1,3})%?"|'(\d{1,3})%?'|\((\d{1,3})%?\))\s*\)/

interface Marker {
  readonly percent: number
  /** The text after the link on its line or the next, empty for a lone link. */
  readonly body: string
}

/** The exact hidden link at the start of a part, with or without body text. */
function readMarker(text: string): Marker | undefined {
  const start = text.trimStart()
  if (start.length === 0) return undefined

  const newline = start.search(/\r?\n/)
  const line = (newline < 0 ? start : start.slice(0, newline)).trim()
  const following = newline < 0 ? "" : start.slice(newline + 1).trim()

  const match = HIDDEN_LINK.exec(line)
  if (!match) return undefined

  const percent = Number(match[1] ?? match[2] ?? match[3])
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return undefined

  return { percent, body: `${line.slice(match[0].length).trim()}${following}` }
}

/** Whether a tool part follows this part in the same assistant message. */
function toolFollows(content: readonly unknown[], partIndex: number): boolean {
  for (let index = partIndex + 1; index < content.length; index++) {
    if (record(content[index])?.type === "tool") return true
  }
  return false
}

/**
 * The percentage in the hidden link that prefixes a reply. The link needs a
 * non-empty body after it, on the same line or the next, so a link-only
 * message never drives the strip. A partial link is ignored while streaming.
 */
export function parseEstimate(text: string): number | undefined {
  const marker = readMarker(text)
  return marker !== undefined && marker.body.length > 0 ? marker.percent : undefined
}

/**
 * The last hidden link written in the current turn, before the revert
 * boundary. Visible replies are the requested source; a marker found in a
 * reasoning part is accepted as a fallback, since some models put it there.
 * A text part that is only the link still counts when a tool call follows in
 * the same message: that is the `Before tools` status line, not a lone reply.
 * The scan runs backwards so a long session stops at the newest marker, and a
 * marker from an earlier turn is ignored so a finished bar cannot bleed into
 * the next turn.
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

  for (let index = end - 1; index >= 0; index--) {
    const message = record(options.messages[index])
    if (message?.type !== "assistant") continue

    const created = messageCreated(message)
    if (started !== undefined && created !== undefined && created < started) break

    const content = message.content
    if (!Array.isArray(content)) continue

    for (let partIndex = content.length - 1; partIndex >= 0; partIndex--) {
      const item = record(content[partIndex])
      // The hidden link prefixes the visible answer. A reasoning marker is a
      // tolerated fallback; quotes and examples elsewhere never count.
      if (item?.type !== "text" && item?.type !== "reasoning") continue

      const text = stringValue(item.text)
      if (text === undefined) continue

      let percent = parseEstimate(text)
      if (percent === undefined && item.type === "text" && toolFollows(content, partIndex)) {
        percent = readMarker(text)?.percent
      }
      if (percent === undefined) continue

      return { percent, messageID: stringValue(message.id), createdAt: created }
    }
  }

  return undefined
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

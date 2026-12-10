import type { PortableTransfer } from "./format"

/**
 * A completed summary compaction keeps the messages after `metadata.keepID`
 * verbatim and replaces everything before them with its summary. Saving only
 * that window keeps a portable file small without losing the context the model
 * would use if the conversation continued.
 *
 * Anything uncertain leaves the transcript untouched: no summary, a native or
 * failed compaction, a missing keepID, or a keepID that is not in the export.
 */
export function trimToLastSummary(data: PortableTransfer): PortableTransfer {
  const messages = data.messages
  const last = findLastCompaction(messages)
  if (!last || !isCompletedSummary(last)) return data

  const keepID = keepIDOf(last)
  if (!keepID) return data

  const start = messages.findIndex((message) => idOf(message) === keepID)
  if (start <= 0 || start >= messages.length) return data

  return { ...data, messages: messages.slice(start) }
}

function findLastCompaction(messages: readonly unknown[]): unknown | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = record(messages[index])
    if (message?.type === "compaction") return message
  }
  return undefined
}

function isCompletedSummary(message: unknown): boolean {
  const value = record(message)
  if (value?.type !== "compaction" || value.status !== "completed") return false
  return typeof value.summary === "string" && value.summary.trim().length > 0
}

function keepIDOf(message: unknown): string | undefined {
  const metadata = record(record(message)?.metadata)
  return typeof metadata?.keepID === "string" ? metadata.keepID : undefined
}

function idOf(message: unknown): string | undefined {
  const id = record(message)?.id
  return typeof id === "string" ? id : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

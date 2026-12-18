import { autoOwner, type HistoryAction, type HistorySession, toHistorySession } from "./history"

/** The host pieces the history keeper uses, declared structurally. */
export interface HistoryContext {
  readonly session: {
    get(input: { readonly sessionID: string }): Promise<unknown | undefined>
    update(input: {
      sessionID: string
      archived?: boolean
      metadata?: Record<string, unknown>
    }): Promise<unknown>
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

/** The child-to-root chain, read directly so a huge session list is never scanned. */
async function chainOf(context: HistoryContext, id: string): Promise<HistorySession[]> {
  const chain: HistorySession[] = []
  const seen = new Set<string>()
  let next: string | undefined = id

  while (next && !seen.has(next)) {
    seen.add(next)
    const session = toHistorySession(await context.session.get({ sessionID: next }))
    if (!session) break
    chain.push(session)
    next = session.parentID
  }

  return chain
}

/**
 * Archives one finished subagent session when it descends from an Auto root.
 * The root itself and every session outside its family are left untouched.
 * Returns whether the session was archived.
 */
export async function archiveAutoChild(
  context: HistoryContext,
  id: string,
  action: HistoryAction = "archive",
): Promise<boolean> {
  if (action !== "archive") return false

  const owner = autoOwner(await chainOf(context, id), id)
  if (!owner) return false

  const info = record(await context.session.get({ sessionID: id }))
  const metadata = record(info?.metadata) ?? {}
  await context.session.update({
    sessionID: id,
    archived: true,
    metadata: { ...metadata, auto: owner },
  })

  return true
}

/**
 * The instruction appended to the system prompt while the model estimate is
 * on. It is kept short because it rides on every request that can show the
 * estimate, and it never changes between turns, so it stays stable for the
 * provider's cache.
 *
 * The marker is a Markdown link whose label and target are both a zero-width
 * space and whose title is the percentage. It renders as nothing, so the reply
 * stays clean, and the answer follows on the next line. Only visible replies
 * are requested: reasoning is hidden and models did not reliably format it.
 * The tool variant adds a short visible status line before each tool call, so a
 * long turn can update between replies. A successful turn end is the completion
 * signal, so the model never has to announce 100.
 */
export const PROGRESS_INSTRUCTION =
  'Prefix every visible reply with this exact hidden link on its own line: `[\u200B](\u200B "N")`, where N is your completion 0-99. It renders as nothing; put the reply on the next line, never the link alone.'

export const PROGRESS_TOOL_INSTRUCTION =
  'Prefix every visible reply with this exact hidden link on its own line: `[\u200B](\u200B "N")`, where N is your completion 0-99. It renders as nothing; put the reply on the next line, never the link alone. Before every tool call, write one short visible status line that starts with the same link, such as "Working".'

export type ProgressUpdates = "replies" | "tools"

function instructionFor(updates: ProgressUpdates): string {
  return updates === "tools" ? PROGRESS_TOOL_INSTRUCTION : PROGRESS_INSTRUCTION
}

export interface FeedbackGate {
  /**
   * The instruction to append to a request, or undefined while the estimate
   * is off or the request belongs to another session.
   */
  instruction(sessionID: string): string | undefined
  /** The server-side switch the TUI drives through RPC. */
  configure(enabled: boolean, sessionID?: string, updates?: ProgressUpdates): void
}

/**
 * The gate is scoped to one session at a time, so subagents and background
 * sessions never receive the instruction. Enabling it without a session is a
 * no-op; the next turn start sends both values again.
 */
export function createFeedbackGate(): FeedbackGate {
  let active: string | undefined
  let updates: ProgressUpdates = "replies"

  return {
    instruction: (sessionID) =>
      active !== undefined && active === sessionID ? instructionFor(updates) : undefined,
    configure: (enabled, sessionID, nextUpdates = "replies") => {
      active = enabled ? sessionID : undefined
      updates = nextUpdates === "tools" ? "tools" : "replies"
    },
  }
}

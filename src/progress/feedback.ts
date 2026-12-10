/**
 * The instruction appended to the system prompt while the model estimate is
 * on. It never changes between turns, so it joins the provider's cached prefix
 * instead of invalidating it.
 *
 * The marker is a Markdown link whose label and target are both a zero-width
 * space and whose title is the percentage. It renders as nothing, so the reply
 * stays clean, and the answer follows on the next line. Reasoning steps carry
 * the same marker so the strip can update between tool calls; reasoning is
 * hidden, so the marker never reaches the conversation. A successful turn end
 * is the completion signal, so the model never has to announce 100.
 */
export const PROGRESS_INSTRUCTION =
  'Prefix each visible reply and every reasoning step with a hidden link on its own line, copying the two invisible characters exactly: `[\u200B](\u200B "N")`, where N is your completion 0-100. The link renders as nothing; put the answer or reasoning on the next line, never a visible reply with only the link. Skip one-step replies. Use 99 at most; a successful turn end marks completion.'

export interface FeedbackGate {
  /**
   * The instruction to append to a request, or undefined while the estimate
   * is off or the request belongs to another session.
   */
  instruction(sessionID: string): string | undefined
  /** The server-side switch the TUI drives through RPC. */
  configure(enabled: boolean, sessionID?: string): void
}

/**
 * The gate is scoped to one session at a time, so subagents and background
 * sessions never receive the instruction. Enabling it without a session is a
 * no-op; the next turn start sends both values again.
 */
export function createFeedbackGate(): FeedbackGate {
  let active: string | undefined

  return {
    instruction: (sessionID) =>
      active !== undefined && active === sessionID ? PROGRESS_INSTRUCTION : undefined,
    configure: (enabled, sessionID) => {
      active = enabled ? sessionID : undefined
    },
  }
}

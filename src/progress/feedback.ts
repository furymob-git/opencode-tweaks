/**
 * The instruction appended to the system prompt while the model estimate is
 * on. It never changes between turns, so it joins the provider's cached prefix
 * instead of invalidating it.
 */
export const PROGRESS_INSTRUCTION =
  "Begin each step with a line containing only %N, your overall completion 0-100. Use 100 only when done. Skip one-step replies."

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

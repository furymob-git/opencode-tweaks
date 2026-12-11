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
  'Prefix every visible reply with this exact hidden link on its own line: `[\u200B](\u200B "N")`, where N is your completion 0-99. It renders as nothing; put the reply on the next line, never the link alone. Every assistant message that calls a tool must start its visible text with the same link followed by a short status, for example `[\u200B](\u200B "45") Working`. Never call a tool without it.'

/**
 * The system copy defines the exact format; this short copy rides in the
 * turn's user message, where the model is about to choose a tool, so it does
 * not lose the rule in a long tool loop.
 */
export const PROGRESS_TOOL_REMINDER =
  "Before each tool call, start the visible text with the hidden progress link and a short status."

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
  /** Whether the tool status rule is the selected update mode. */
  toolMode(): boolean
}

/**
 * The gate is scoped to the sessions the user armed, so subagents and
 * background sessions never receive the instruction by accident. A session is
 * added or removed on its own, which lets several tabs keep their own gate at
 * the same time. Enabling it without a session is a no-op; disabling it
 * without a session clears every gate.
 */
export function createFeedbackGate(): FeedbackGate {
  const active = new Set<string>()
  let updates: ProgressUpdates = "replies"

  return {
    instruction: (sessionID) => (active.has(sessionID) ? instructionFor(updates) : undefined),
    configure: (enabled, sessionID, nextUpdates = "replies") => {
      updates = nextUpdates === "tools" ? "tools" : "replies"
      if (sessionID === undefined) {
        if (!enabled) active.clear()
        return
      }
      if (enabled) active.add(sessionID)
      else active.delete(sessionID)
    },
    toolMode: () => updates === "tools",
  }
}

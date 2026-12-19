/** One rung of the ladder: a model with its estimated quality and cost. */
export interface LadderEntry {
  readonly model: string
  readonly quality: number
  readonly cost: number
}

export interface EscalationState {
  /** Models already attempted, oldest first. */
  readonly tried: readonly string[]
  readonly failures: number
}

export interface Escalation {
  readonly model?: string
  readonly stop?: string
}

/** Cheapest and weakest first, so an escalation walks up one rung. */
export function buildLadder(entries: readonly LadderEntry[]): LadderEntry[] {
  return [...entries].sort(
    (a, b) => a.quality - b.quality || a.cost - b.cost || a.model.localeCompare(b.model),
  )
}

/**
 * The next model to try after a failure. It stops after the configured number
 * of escalations or when no stronger model is left, instead of looping.
 */
export function escalate(
  ladder: readonly LadderEntry[],
  state: EscalationState,
  maxEscalations = 2,
): Escalation {
  if (state.failures >= maxEscalations) {
    return { stop: `max escalations (${maxEscalations}) reached` }
  }

  const last = state.tried.at(-1)
  const index = last === undefined ? -1 : ladder.findIndex((entry) => entry.model === last)
  const next = ladder.slice(index + 1).find((entry) => !state.tried.includes(entry.model))

  return next ? { model: next.model } : { stop: "no stronger model left" }
}

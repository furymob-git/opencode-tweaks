/** What one best-of-N candidate produced. */
export interface CandidateResult {
  readonly id: string
  readonly testsPassed: boolean
  readonly reviewScore: number
  readonly diffLines: number
  readonly summary?: string
}

export interface Selection {
  readonly chosen: CandidateResult
  readonly ranked: readonly CandidateResult[]
  readonly reason: string
}

/**
 * Picks the best candidate: tests first, then the review score, then the
 * smaller diff. Ties break on the ID so a run is reproducible.
 */
export function selectCandidate(candidates: readonly CandidateResult[]): Selection | undefined {
  if (candidates.length === 0) return undefined

  const ranked = [...candidates].sort(
    (a, b) =>
      Number(b.testsPassed) - Number(a.testsPassed) ||
      b.reviewScore - a.reviewScore ||
      a.diffLines - b.diffLines ||
      a.id.localeCompare(b.id),
  )

  const chosen = ranked[0]
  if (!chosen) return undefined

  const reason = chosen.testsPassed
    ? "passing tests"
    : chosen.reviewScore > 0
      ? "best review score"
      : "smallest diff"

  return { chosen, ranked, reason }
}

/** The note the selector hands to the chosen worker, with the losers' ideas. */
export function ideaPrompt(selection: Selection): string {
  const others = selection.ranked
    .filter((candidate) => candidate.id !== selection.chosen.id)
    .map(
      (candidate) =>
        `- ${candidate.id}: ${candidate.summary ?? "no summary"} (${candidate.diffLines} lines, review ${candidate.reviewScore})`,
    )

  if (others.length === 0) return `Keep your patch ${selection.chosen.id}.`
  return [
    `Keep your patch ${selection.chosen.id} (${selection.reason}), but consider what the other candidates did:`,
    ...others,
    "Merge the good ideas only if they stay consistent with passing tests.",
  ].join("\n")
}

export interface BestOfNOps {
  /** Runs one candidate; implementations may run them in parallel. */
  spawn(index: number): Promise<CandidateResult>
}

/** Runs N candidates at once and selects the best. N is clamped to 1-3. */
export async function runBestOfN(ops: BestOfNOps, n: number): Promise<Selection | undefined> {
  const count = Math.max(1, Math.min(3, Math.floor(n)))
  const results = await Promise.all(Array.from({ length: count }, (_, index) => ops.spawn(index)))
  return selectCandidate(results)
}

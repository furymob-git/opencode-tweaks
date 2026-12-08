/**
 * The last timestamps this PC and the repository file agreed on. Timestamps
 * are compared for equality and for direction, so a clock that is behind on
 * one PC cannot turn a real edit into a silent overwrite.
 */
export interface SyncState {
  readonly fileUpdatedAt: number
  readonly localUpdatedAt: number
}

export type SyncDecision =
  | "in-sync"
  | "import"
  | "push"
  | "pull"
  | "conflict"
  | "stale-file"
  | "stale-local"

export interface SyncInput {
  readonly state: SyncState | undefined
  readonly fileUpdatedAt: number
  readonly localUpdatedAt: number | undefined
}

export function decideSync(input: SyncInput): SyncDecision {
  const { state, fileUpdatedAt, localUpdatedAt } = input
  if (localUpdatedAt === undefined) return "import"
  if (fileUpdatedAt === localUpdatedAt) return "in-sync"
  // A conversation and a file that were never synced on this PC have no common
  // base, so neither side is allowed to win on its own.
  if (!state) return "conflict"

  const fileChanged = fileUpdatedAt !== state.fileUpdatedAt
  const localChanged = localUpdatedAt !== state.localUpdatedAt

  if (!fileChanged && !localChanged) return "conflict"
  if (fileChanged && !localChanged) {
    return fileUpdatedAt > state.fileUpdatedAt ? "pull" : "stale-file"
  }
  if (!fileChanged && localChanged) {
    return localUpdatedAt > state.localUpdatedAt ? "push" : "stale-local"
  }
  return "conflict"
}

export function nextState(fileUpdatedAt: number, localUpdatedAt: number): SyncState {
  return { fileUpdatedAt, localUpdatedAt }
}

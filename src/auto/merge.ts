/** One finished task waiting to enter the integration base. */
export interface MergeCandidate {
  readonly id: string
  readonly branch: string
  readonly files: readonly string[]
  /** The task worktree, when the branch was produced in one. */
  readonly worktree?: string
}

export interface MergePreview {
  readonly clean: boolean
  readonly conflicts: readonly string[]
}

/**
 * The git work, injected so the queue's decisions are testable without a
 * repository. The real adapter runs merge-tree, rebase, install and checks.
 */
export interface MergeOps {
  /** In-memory merge preview against the current base. */
  preview(candidate: MergeCandidate): Promise<MergePreview>
  /** Rebase the candidate on the current base, in its own worktree. */
  rebase(candidate: MergeCandidate): Promise<MergePreview>
  /** Regenerate lockfiles in the candidate and commit the result. */
  regenerate(candidate: MergeCandidate): Promise<void>
  /** Run the affected checks on the rebased branch. */
  verify(candidate: MergeCandidate): Promise<{ ok: boolean; output: string }>
  /** Fast-forward the integration base to the candidate. */
  integrate(candidate: MergeCandidate): Promise<void>
}

export interface MergeFailure {
  readonly id: string
  readonly reason: "conflict" | "verify" | "error"
  readonly detail: string
}

export interface MergeReport {
  readonly merged: readonly string[]
  readonly failed?: MergeFailure
  readonly log: readonly string[]
}

const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
  "Cargo.lock",
  "uv.lock",
  "poetry.lock",
  "composer.lock",
  "Gemfile.lock",
  "go.sum",
])

/** Whether a path names a dependency lock. */
export function isLockfile(file: string): boolean {
  return LOCKFILES.has(file.replace(/\\/g, "/").split("/").pop() ?? file)
}

/** Whether a task changed a dependency lock, which must be regenerated. */
export function touchesLockfile(files: readonly string[]): boolean {
  return files.some(isLockfile)
}

/**
 * Groups tasks that share files and keeps each group in plan order, so a file
 * is never touched by two merges separated by unrelated ones. Groups follow
 * the plan's dependency order (first appearance).
 */
export function orderForMerge(candidates: readonly MergeCandidate[]): MergeCandidate[] {
  const parent = candidates.map((_, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root] as number
    parent[index] = root
    return root
  }
  const union = (a: number, b: number) => {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB)
  }

  const owner = new Map<string, number>()
  candidates.forEach((candidate, index) => {
    for (const file of candidate.files) {
      const previous = owner.get(file)
      if (previous === undefined) owner.set(file, index)
      else union(previous, index)
    }
  })

  const groups = new Map<number, number[]>()
  candidates.forEach((_, index) => {
    const root = find(index)
    groups.set(root, [...(groups.get(root) ?? []), index])
  })

  return [...groups.keys()]
    .sort((a, b) => a - b)
    .flatMap((root) => (groups.get(root) ?? []).map((index) => candidates[index] as MergeCandidate))
}

/**
 * Merges one candidate at a time. A conflict is rebased in the candidate's
 * worktree and the queue stops if it persists; a failed check stops it too,
 * so the base never moves past a red result.
 */
export async function runMergeQueue(
  ops: MergeOps,
  candidates: readonly MergeCandidate[],
): Promise<MergeReport> {
  const merged: string[] = []
  const log: string[] = []

  for (const candidate of orderForMerge(candidates)) {
    log.push(`candidate ${candidate.id} (${candidate.branch})`)

    try {
      const preview = await ops.preview(candidate)
      if (!preview.clean) log.push(`  conflict: ${preview.conflicts.join(", ")}`)

      // Always rebase: even a conflict-free branch stops fast-forwarding once
      // the base moved, and a rebase in the task worktree fixes both.
      const rebased = await ops.rebase(candidate)
      if (!rebased.clean) {
        log.push(`  rebase conflict: ${rebased.conflicts.join(", ")}; stopping`)
        return {
          merged,
          failed: {
            id: candidate.id,
            reason: "conflict",
            detail: rebased.conflicts.join(", "),
          },
          log,
        }
      }

      if (touchesLockfile(candidate.files)) {
        log.push("  lockfile touched: regenerating")
        await ops.regenerate(candidate)
      }

      const verified = await ops.verify(candidate)
      if (!verified.ok) {
        log.push("  verification failed; stopping")
        return {
          merged,
          failed: { id: candidate.id, reason: "verify", detail: verified.output.slice(-2000) },
          log,
        }
      }

      await ops.integrate(candidate)
      merged.push(candidate.id)
      log.push("  merged")
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      log.push(`  error: ${detail}; stopping`)
      return { merged, failed: { id: candidate.id, reason: "error", detail }, log }
    }
  }

  return { merged, log }
}

import type { CommandRunner } from "./git-merge"

export interface CommitInput {
  readonly directory: string
  readonly branch: string
  readonly message: string
}

export interface CommitResult {
  readonly committed: boolean
  readonly branch: string
  readonly error?: string
}

/**
 * Commits a worker's changes in its worktree so the merge queue has a branch
 * to integrate. A detached checkout is put on the task branch first; an
 * existing branch is reused. Nothing is pushed.
 */
export function worktreeCommitter(
  run: CommandRunner,
): (input: CommitInput) => Promise<CommitResult> {
  return async (input) => {
    const head = await run(["git", "rev-parse", "--abbrev-ref", "HEAD"], input.directory)
    const current = head.stdout.trim()
    let branch = input.branch

    if (!current || current === "HEAD") {
      const switched = await run(["git", "switch", "-C", input.branch], input.directory)
      if (switched.code !== 0) {
        return { committed: false, branch: input.branch, error: switched.stderr.trim() }
      }
    } else {
      branch = current
    }

    await run(["git", "add", "-A"], input.directory)
    const staged = await run(["git", "diff", "--cached", "--quiet"], input.directory)
    if (staged.code === 0) return { committed: false, branch }

    const committed = await run(
      ["git", "commit", "-m", input.message, "--no-verify"],
      input.directory,
    )
    if (committed.code !== 0) {
      return { committed: false, branch, error: committed.stderr.trim() }
    }

    return { committed: true, branch }
  }
}

import { basename, dirname, join } from "node:path"

/** The worktree calls Auto uses, declared structurally. */
export interface WorktreeContext {
  readonly worktree: {
    create(input: {
      readonly projectID: string
      readonly from?: string
      readonly branch?: string
      readonly directory?: string
      readonly name?: string
    }): Promise<{ readonly directory: string }>
    remove(input: {
      readonly projectID: string
      readonly directory: string
      readonly force: boolean
    }): Promise<void>
  }
}

export interface WorktreeRef {
  readonly directory: string
}

export type CleanupOutcome = "kept" | "removed" | "failed"

function hash(text: string): string {
  let value = 0
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0
  return value.toString(36).slice(0, 6)
}

/**
 * A stable, readable ID for one delegated task. The brief hash keeps two
 * workers of the same conductor session from sharing a worktree.
 */
export function worktreeID(sessionID: string, role: string, task?: string): string {
  const tail = sessionID.replace(/[^a-zA-Z0-9]/g, "").slice(-8)
  return `${role}-${hash(task ?? role)}-${tail}`
}

/**
 * A sibling of the workspace, never inside it: a nested worktree would show up
 * as untracked files in the main checkout.
 */
export function worktreePath(sourceDirectory: string, id: string): string {
  const source = sourceDirectory.replace(/[\\/]+$/, "")
  return join(dirname(source), `${basename(source)}-auto-${id}`)
}

export interface PrepareInput {
  /** The project the workspace belongs to; the host API needs it. */
  readonly projectID: string
  /** Where the main checkout is, used to suggest a sibling directory. */
  readonly sourceDirectory: string
  readonly id: string
}

/** Creates the worktree, letting the host strategy pick the real directory. */
export async function prepareWorktree(
  context: WorktreeContext,
  input: PrepareInput,
): Promise<WorktreeRef> {
  const created = await context.worktree.create({
    projectID: input.projectID,
    directory: worktreePath(input.sourceDirectory, input.id),
    name: input.id,
  })
  return { directory: created.directory }
}

export interface CleanupInput {
  readonly projectID: string
  readonly directory: string
  readonly keep: boolean
}

/**
 * Removes a worktree only when asked and only without force. A dirty worktree
 * makes git refuse, and that refusal is the safe outcome: the work stays.
 */
export async function cleanupWorktree(
  context: WorktreeContext,
  input: CleanupInput,
): Promise<CleanupOutcome> {
  if (input.keep) return "kept"
  try {
    await context.worktree.remove({
      projectID: input.projectID,
      directory: input.directory,
      force: false,
    })
    return "removed"
  } catch {
    return "failed"
  }
}

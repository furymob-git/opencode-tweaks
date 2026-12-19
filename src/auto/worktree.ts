import { existsSync, lstatSync, readdirSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs"
import { basename, dirname, join } from "node:path"

/**
 * Whether a directory is the root of a git checkout. Only the directory
 * itself is checked: an ancestor repository (a dotfiles repo at home, for
 * instance) must not make an unrelated workspace look like one. A conductor
 * started in a subdirectory therefore runs in place, which costs isolation
 * but can never create a worktree for the wrong project.
 *
 * A linked worktree has a `.git` file instead of a directory, so mere
 * existence is the test.
 */
export function isGitWorkspace(
  directory: string,
  exists: (path: string) => boolean = existsSync,
): boolean {
  return exists(join(directory.replace(/[\\/]+$/, ""), ".git"))
}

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
  /** The directory the host API created and removes. */
  readonly directory: string
  /** The actual checkout, which can be nested inside the created directory. */
  readonly checkout: string
}

export type CleanupOutcome = "kept" | "removed" | "failed"
export type LinkOutcome = "linked" | "skipped" | "failed"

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
  return { directory: created.directory, checkout: checkoutRoot(created.directory) }
}

/**
 * The real checkout. A host strategy may put the git worktree inside a
 * container directory, so the one with a `.git` entry wins.
 */
export function checkoutRoot(directory: string): string {
  if (existsSync(join(directory, ".git"))) return directory

  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(directory, entry.name)
      if (existsSync(join(candidate, ".git"))) return candidate
    }
  } catch {
    // A missing or unreadable directory is handled by the caller.
  }

  return directory
}

/**
 * Shares the main checkout's dependencies with a worktree instead of
 * reinstalling them. Windows uses a junction (no admin right needed), other
 * platforms a directory symlink. Never overwrites anything.
 */
export function linkNodeModules(checkout: string, sourceDirectory: string): LinkOutcome {
  const target = join(sourceDirectory, "node_modules")
  const link = join(checkout, "node_modules")

  try {
    if (!existsSync(target) || existsSync(link)) return "skipped"
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir")
    return "linked"
  } catch {
    return "failed"
  }
}

/**
 * Drops the shared-dependency link before a worktree is removed. A real
 * directory is never touched: only a symbolic link or junction is removed.
 */
export function unlinkNodeModules(checkout: string): boolean {
  const link = join(checkout, "node_modules")

  try {
    if (!existsSync(link) || !lstatSync(link).isSymbolicLink()) return false
    if (process.platform === "win32") rmdirSync(link)
    else unlinkSync(link)
    return true
  } catch {
    return false
  }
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

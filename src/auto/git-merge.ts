import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { isLockfile, type MergeCandidate, type MergeOps, type MergePreview } from "./merge"

const exec = promisify(execFile)

export interface CommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** Runs one argv command in a directory. Injected so tests need no git. */
export type CommandRunner = (command: readonly string[], cwd: string) => Promise<CommandResult>

/** The real runner: no shell, so arguments are never re-interpreted. */
export function processRunner(): CommandRunner {
  return async (command, cwd) => {
    const [file, ...args] = command
    if (!file) throw new Error("empty command")

    try {
      const { stdout, stderr } = await exec(file, args, { cwd, maxBuffer: 16 * 1024 * 1024 })
      return { code: 0, stdout, stderr }
    } catch (error) {
      const failed = error as { code?: number; stdout?: string; stderr?: string }
      return {
        code: typeof failed.code === "number" ? failed.code : 1,
        stdout: failed.stdout ?? "",
        stderr: failed.stderr ?? String(error),
      }
    }
  }
}

export interface GitMergeOptions {
  readonly run: CommandRunner
  /** The integration checkout where the base branch advances. */
  readonly baseDirectory: string
  /** Base ref, `HEAD` by default; it moves after each integration. */
  readonly base?: string
  /** The task worktree for a candidate, when it has one. */
  readonly worktreeFor: (candidate: MergeCandidate) => string | undefined
  /** Affected checks, as argv strings, run in the candidate worktree. */
  readonly verify?: readonly string[]
  /** Dependency install used to regenerate a lockfile. */
  readonly install?: readonly string[]
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

/** The merge-tree output is the tree id, then one conflict path per line. */
export function parseMergeTree(stdout: string): string[] {
  const [first, ...rest] = lines(stdout)
  const entries = first && /^[0-9a-f]{40,64}$/i.test(first) ? rest : [first, ...rest]
  return entries.filter((line): line is string => line !== undefined)
}

/** Splits an argv string; no shell operators are supported here. */
export function argv(command: string): string[] {
  return command.split(/\s+/).filter((part) => part.length > 0)
}

/**
 * The real MergeOps over git. The queue decides; this adapter only runs the
 * commands: merge-tree for a preview, rebase (then abort) for a conflict,
 * install + commit for a lockfile, checks, and a fast-forward.
 */
export function gitMergeOps(options: GitMergeOptions): MergeOps {
  const base = options.base ?? "HEAD"
  const run = options.run

  const checkoutFor = (candidate: MergeCandidate): string => {
    const directory = options.worktreeFor(candidate)
    if (!directory) throw new Error(`no worktree for ${candidate.id}`)
    return directory
  }

  return {
    preview: async (candidate): Promise<MergePreview> => {
      const result = await run(
        ["git", "merge-tree", "--write-tree", "--name-only", base, candidate.branch],
        options.baseDirectory,
      )
      if (result.code === 0) return { clean: true, conflicts: [] }
      if (result.code === 1) return { clean: false, conflicts: parseMergeTree(result.stdout) }
      throw new Error(`merge-tree failed: ${result.stderr.trim()}`)
    },

    rebase: async (candidate): Promise<MergePreview> => {
      const cwd = checkoutFor(candidate)
      // Resolve the base in the integration checkout: inside the task
      // worktree, HEAD is the task branch, so rebasing onto it would be a no-op.
      const resolved = await run(["git", "rev-parse", base], options.baseDirectory)
      const target = resolved.stdout.trim() || base
      const rebased = await run(["git", "rebase", target], cwd)
      if (rebased.code === 0) return { clean: true, conflicts: [] }

      const unmerged = await run(["git", "diff", "--name-only", "--diff-filter=U"], cwd)
      await run(["git", "rebase", "--abort"], cwd)
      return { clean: false, conflicts: lines(unmerged.stdout) }
    },

    regenerate: async (candidate): Promise<void> => {
      const cwd = checkoutFor(candidate)
      const install = options.install ?? (process.platform === "win32" ? ["npm.cmd"] : ["npm"])
      const command = install.includes("install")
        ? install
        : [...install, "install", "--package-lock-only"]

      const installed = await run(command, cwd)
      if (installed.code !== 0) {
        throw new Error(`lockfile install failed: ${installed.stderr.trim()}`)
      }

      const locks = candidate.files.filter(isLockfile)
      if (locks.length === 0) return

      await run(["git", "add", "--", ...locks], cwd)
      const staged = await run(["git", "diff", "--cached", "--quiet"], cwd)
      if (staged.code === 1) {
        await run(["git", "commit", "-m", "chore: regenerate lockfile", "--no-verify"], cwd)
      }
    },

    verify: async (candidate) => {
      const cwd = checkoutFor(candidate)
      const output: string[] = []

      for (const command of options.verify ?? []) {
        const result = await run(argv(command), cwd)
        output.push(`$ ${command}`, result.stdout.trim(), result.stderr.trim())
        if (result.code !== 0) return { ok: false, output: output.filter(Boolean).join("\n") }
      }

      return { ok: true, output: output.filter(Boolean).join("\n") }
    },

    integrate: async (candidate): Promise<void> => {
      const result = await run(
        ["git", "merge", "--ff-only", candidate.branch],
        options.baseDirectory,
      )
      if (result.code !== 0) {
        throw new Error(`fast-forward failed: ${result.stderr.trim()}`)
      }
    },
  }
}

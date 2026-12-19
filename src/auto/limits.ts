/** One rule of a session permission ruleset. */
export interface PermissionRule {
  readonly action: string
  readonly resource: string
  readonly effect: "allow" | "deny" | "ask"
}

/** Extra narrowing for one delegation, set by the conductor. */
export interface DelegationLimits {
  /** Tool actions the child must not use, such as webfetch or subagent. */
  readonly deny?: readonly string[]
  /** Shell command prefixes the child may run. Everything else is denied. */
  readonly commands?: readonly string[]
}

const EDIT_ACTIONS = ["edit", "write", "patch"] as const
const SHELL_ACTIONS = ["shell", "bash"] as const

/**
 * The permission patterns of one owned path. The exact path covers a file and
 * the tree pattern covers a directory, so a brief never has to say which one
 * it meant. The host normalizes backslashes and matches case-insensitively on
 * Windows.
 */
export function ownedPatterns(path: string): string[] {
  const normalized = path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .replace(/\/\*\*$/, "")
  if (!normalized) return []

  return [normalized, `${normalized}/**`]
}

/**
 * Owned paths as the worktree-relative patterns the host matches. An absolute
 * path under the workspace loses its prefix, so a planner that returns
 * absolute paths cannot lock its own worker out.
 */
export function ownedFiles(files: readonly string[], directory: string | undefined): string[] {
  if (!directory) return [...files]
  const root = directory.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()

  return files.map((file) => {
    const normalized = file.trim().replaceAll("\\", "/")
    return normalized.toLowerCase().startsWith(`${root}/`)
      ? normalized.slice(root.length + 1)
      : file
  })
}

export interface LimitInput {
  /** The role may write files. Read-only roles never get an edit exception. */
  readonly mayEdit: boolean
  /** The role may run shell commands. */
  readonly mayShell: boolean
  /** Files the task owns; empty means no scope. */
  readonly files: readonly string[]
  readonly limits?: DelegationLimits
}

/**
 * The session ruleset for one delegation: a pure narrowing of the agent's own
 * rules. Broad denies come first and exceptions after, because the last
 * matching rule wins. It never emits `ask`: nobody could answer it during an
 * Auto turn, so the turn would hang.
 */
export function delegationPermissions(input: LimitInput): PermissionRule[] {
  const rules: PermissionRule[] = []
  const deny = new Set(input.limits?.deny ?? [])
  const editDenied = deny.has("edit")
  const shellDenied = deny.has("shell") || deny.has("bash")

  // Edit scope: deny the whole family first, then allow the owned paths.
  const scope =
    input.mayEdit && !editDenied ? input.files.flatMap((file) => ownedPatterns(file)) : []
  if (scope.length > 0) {
    for (const action of EDIT_ACTIONS) {
      if (deny.has(action)) continue
      rules.push({ action, resource: "*", effect: "deny" })
      for (const pattern of scope) rules.push({ action, resource: pattern, effect: "allow" })
    }
  }

  // Explicit tool denies for the edit family.
  for (const action of EDIT_ACTIONS) {
    if (deny.has(action) || (editDenied && action === "edit")) {
      rules.push({ action, resource: "*", effect: "deny" })
    }
  }

  // Command allowlist: only when the role could run a shell at all.
  const commands =
    input.mayShell && !shellDenied
      ? (input.limits?.commands ?? []).map((command) => command.trim()).filter(Boolean)
      : []
  if (commands.length > 0) {
    for (const action of SHELL_ACTIONS) {
      if (deny.has(action)) continue
      rules.push({ action, resource: "*", effect: "deny" })
      for (const command of commands) {
        // A trailing " *" also matches the bare command, per the host matcher.
        const pattern = command.endsWith("*") ? command : `${command} *`
        rules.push({ action, resource: pattern, effect: "allow" })
      }
    }
  }

  for (const action of SHELL_ACTIONS) {
    if (deny.has(action) || (shellDenied && action === "shell")) {
      rules.push({ action, resource: "*", effect: "deny" })
    }
  }

  // Everything else is a plain deny.
  for (const action of deny) {
    if (
      (EDIT_ACTIONS as readonly string[]).includes(action) ||
      (SHELL_ACTIONS as readonly string[]).includes(action)
    ) {
      continue
    }
    rules.push({ action, resource: "*", effect: "deny" })
  }

  return rules
}

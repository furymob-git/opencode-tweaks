import type { PortableTransfer } from "./format"

export interface PortableEnvironment {
  /** The server user's home directory. */
  readonly home?: string
  /** The workspace the portable file belongs to. */
  readonly workspace: string
}

export const PORTABLE_WORKSPACE = "<workspace>"
export const PORTABLE_HOME = "~"

/**
 * Replaces the workspace and home directories in every exported string, so a
 * portable file never carries a username or a machine-specific location. The
 * workspace goes first because it usually sits inside the home directory.
 * User prompt text is kept exactly as typed.
 */
export function anonymizePortable(
  data: PortableTransfer,
  environment: PortableEnvironment,
): PortableTransfer {
  const replace = replacer(environment)
  return {
    ...data,
    info: scrub(data.info, replace) as PortableTransfer["info"],
    messages: data.messages.map((message) => scrubMessage(message, replace)),
  }
}

type Replace = (value: string) => string

function replacer(environment: PortableEnvironment): Replace {
  const paths: Array<readonly [string, string]> = []
  const workspace = cleanPath(environment.workspace)
  const home = environment.home ? cleanPath(environment.home) : undefined
  if (workspace) paths.push([workspace, PORTABLE_WORKSPACE])
  if (home) paths.push([home, PORTABLE_HOME])

  const rules = paths.flatMap(([path, replacement]) =>
    variants(path).map((variant) => ({
      expression: pathExpression(variant),
      replacement,
    })),
  )

  return (value) => {
    let result = value
    for (const rule of rules) result = result.replace(rule.expression, rule.replacement)
    return result
  }
}

/**
 * A path can appear with either separator after it was printed by a tool, and
 * the same folder can be quoted or followed by punctuation. The lookahead
 * keeps a sibling whose name extends the path from being rewritten.
 */
function pathExpression(path: string): RegExp {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`${escaped}(?![A-Za-z0-9_.-])`, "gi")
}

function variants(path: string): string[] {
  const slashed = path.replaceAll("\\", "/")
  return slashed === path ? [path] : [path, slashed]
}

function cleanPath(path: string): string {
  if (!path) return ""
  if (path === "/" || /^[A-Za-z]:[\\/]$/.test(path)) return path
  return path.replace(/[\\/]+$/, "")
}

function scrub(value: unknown, replace: Replace): unknown {
  if (typeof value === "string") return replace(value)
  if (Array.isArray(value)) return value.map((item) => scrub(item, replace))
  if (!isRecord(value)) return value

  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) result[key] = scrub(item, replace)
  return result
}

function scrubMessage(message: unknown, replace: Replace): unknown {
  if (!isRecord(message)) return scrub(message, replace)

  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(message)) {
    // The user's prompt is content, not machine metadata. Keep it verbatim.
    result[key] = message.type === "user" && key === "text" ? value : scrub(value, replace)
  }
  return result
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

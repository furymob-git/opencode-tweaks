import { join } from "node:path"

/**
 * One portable conversation is one JSON file in the workspace. Keeping the
 * format versioned and self-describing means an old file stays readable, and a
 * file that is not ours is reported instead of parsed by guesswork.
 */
export const PORTABLE_FORMAT = "opencode-tweaks.portable"
export const PORTABLE_VERSION = 1
export const MIN_PASSWORD_LENGTH = 12

const SESSION_ID = /^ses_[A-Za-z0-9_-]+$/

/**
 * The parts of the native session transfer the plugin relies on. The export
 * carries more fields; they ride along in the index signature and are given
 * back to the import untouched.
 */
export interface PortableInfo {
  readonly id: string
  readonly parentID?: string
  readonly projectID: string
  readonly title?: string
  readonly time: {
    readonly updated: number
    readonly [key: string]: unknown
  }
  readonly location: {
    readonly directory: string
    readonly [key: string]: unknown
  }
  readonly [key: string]: unknown
}

export interface PortableTransfer {
  readonly info: PortableInfo
  readonly messages: readonly unknown[]
}

export interface PortableFile {
  readonly format: typeof PORTABLE_FORMAT
  readonly version: typeof PORTABLE_VERSION
  readonly data: PortableTransfer
}

export interface PortableEntry {
  readonly sessionID: string
  readonly title: string
  readonly updatedAt: number
  readonly size: number
  readonly path: string
  readonly status: "ok" | "invalid"
  /** True when the file is encrypted and needs a password. */
  readonly locked?: boolean
  readonly error?: string
}

export function isSessionID(value: string): boolean {
  return SESSION_ID.test(value)
}

export function portableDirectory(root: string): string {
  return join(root, ".opencode", "portable")
}

export function portablePath(root: string, sessionID: string): string {
  if (!isSessionID(sessionID)) throw new Error(`Invalid session ID "${sessionID}"`)
  return join(portableDirectory(root), `${sessionID}.portable`)
}

/** Version 1 stored plain JSON under a .json extension. Keep reading it. */
export function legacyPortablePath(root: string, sessionID: string): string {
  if (!isSessionID(sessionID)) throw new Error(`Invalid session ID "${sessionID}"`)
  return join(portableDirectory(root), `${sessionID}.json`)
}

export function portableTitle(info: PortableInfo): string {
  const title = info.title?.trim()
  return title ? title : "Untitled conversation"
}

/**
 * The export comes from the client and the file comes from disk, so both
 * paths check the same shape before the data is written or handed to import.
 */
export function validateTransfer(value: unknown): PortableTransfer {
  if (!isRecord(value)) throw new Error("The portable data is not an object")

  const info = value.info
  const messages = value.messages
  if (!isInfo(info)) throw new Error("The portable data has no session info")
  if (!Array.isArray(messages) || !messages.every(isRecord)) {
    throw new Error("The portable data has no messages")
  }

  return { info, messages }
}

export function encodePortable(data: PortableTransfer): string {
  const file: PortableFile = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    data: validateTransfer(data),
  }
  return JSON.stringify(file)
}

export function decodePortable(text: string): { file?: PortableFile; error?: string } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The portable file is not valid JSON" }
  }

  if (!isRecord(value)) return { error: "The portable file is not an object" }
  if (value.format !== PORTABLE_FORMAT) return { error: "The portable file has an unknown format" }
  if (value.version !== PORTABLE_VERSION) {
    return { error: `The portable file uses unsupported version ${String(value.version)}` }
  }

  try {
    const data = validateTransfer(value.data)
    return { file: { format: PORTABLE_FORMAT, version: PORTABLE_VERSION, data } }
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The portable file is incomplete" }
  }
}

/**
 * A recovery file stays a plain session transfer so the native
 * `opencode session import <file>` can read it if the plugin cannot.
 */
export function encodeRecovery(data: PortableTransfer): string {
  return JSON.stringify(validateTransfer(data))
}

function isInfo(value: unknown): value is PortableInfo {
  if (!isRecord(value)) return false
  if (typeof value.id !== "string" || !isSessionID(value.id)) return false
  if (typeof value.projectID !== "string") return false
  if (value.parentID !== undefined && typeof value.parentID !== "string") return false
  if (value.title !== undefined && typeof value.title !== "string") return false
  if (!isRecord(value.time) || typeof value.time.updated !== "number") return false
  if (!isRecord(value.location) || typeof value.location.directory !== "string") return false
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

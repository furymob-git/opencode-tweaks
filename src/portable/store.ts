import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"
import { anonymizePortable } from "./anonymize"
import {
  decodePortable,
  encodePortable,
  encodeRecovery,
  isSessionID,
  type PortableEntry,
  type PortableTransfer,
  portableDirectory,
  portablePath,
  portableTitle,
  validateTransfer,
} from "./format"

export interface PortableScan {
  readonly directory: string
  readonly entries: readonly PortableEntry[]
}

export interface PortableRead {
  readonly data?: PortableTransfer
  readonly error?: string
}

export interface PortableWrite {
  readonly path: string
}

export interface PortableRemove {
  readonly removed: boolean
}

export interface PortableRecovery {
  readonly path: string
}

export interface WriteOptions {
  /** Overwrites a file that is not valid JSON, after the user chose to keep the local copy. */
  readonly force?: boolean
  /** Refuses to write when the file already exists, for a first export. */
  readonly createOnly?: boolean
  /** Refuses to write when the file changed since this timestamp was read. */
  readonly expectedUpdatedAt?: number
  /** Replaces the workspace and home directories before encoding. */
  readonly anonymize?: boolean
}

export interface PortableStoreOptions {
  /** Overrides the server user's home directory, for tests. */
  readonly home?: string
}

export interface RemoveOptions {
  /** Refuses to remove when the file changed since this timestamp was read. */
  readonly expectedUpdatedAt?: number
}

export interface PortableStore {
  scan(): Promise<PortableScan>
  read(sessionID: string): Promise<PortableRead>
  write(data: PortableTransfer, options?: WriteOptions): Promise<PortableWrite>
  remove(sessionID: string, options?: RemoveOptions): Promise<PortableRemove>
  recovery(data: PortableTransfer): Promise<PortableRecovery>
  cleanup(path: string): Promise<void>
}

interface Cached {
  readonly mtimeMs: number
  readonly size: number
  readonly entry: PortableEntry
}

const TEMP_AGE_MS = 10 * 60_000

/**
 * The server owns every file operation. The TUI only asks for a scan, a read,
 * or a write, so a remote TUI cannot end up writing on its own machine.
 */
export function createPortableStore(
  root: string,
  options: PortableStoreOptions = {},
): PortableStore {
  const directory = portableDirectory(root)
  const cache = new Map<string, Cached>()
  const home = options.home ?? homedir()

  async function scan(): Promise<PortableScan> {
    let names: string[]
    try {
      names = await readdir(directory)
    } catch (error) {
      if (isMissing(error)) return { directory, entries: [] }
      throw error
    }

    const entries: PortableEntry[] = []
    for (const name of names) {
      const path = join(directory, name)
      if (name.endsWith(".json.tmp")) {
        await removeOldTemp(path)
        continue
      }
      if (!name.endsWith(".json")) continue

      const sessionID = name.slice(0, -".json".length)
      if (!isSessionID(sessionID)) continue
      entries.push(await readEntry(path, sessionID))
    }

    entries.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))
    return { directory, entries }
  }

  async function readEntry(path: string, sessionID: string): Promise<PortableEntry> {
    const info = await stat(path)
    const cached = cache.get(path)
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      return cached.entry
    }

    const entry = await parseEntry(path, sessionID, info.size)
    cache.set(path, { mtimeMs: info.mtimeMs, size: info.size, entry })
    return entry
  }

  async function parseEntry(path: string, sessionID: string, size: number): Promise<PortableEntry> {
    const invalid = (error: string): PortableEntry => ({
      sessionID,
      title: sessionID,
      updatedAt: 0,
      size,
      path,
      status: "invalid",
      error,
    })

    let text: string
    try {
      text = await readFile(path, "utf8")
    } catch (error) {
      return invalid(errorText(error))
    }

    const decoded = decodePortable(text)
    if (!decoded.file) return invalid(decoded.error ?? "The portable file is invalid")
    if (decoded.file.data.info.id !== sessionID) {
      return invalid("The session ID in the file does not match the file name")
    }

    return {
      sessionID,
      title: portableTitle(decoded.file.data.info),
      updatedAt: decoded.file.data.info.time.updated,
      size,
      path,
      status: "ok",
    }
  }

  async function read(sessionID: string): Promise<PortableRead> {
    const path = portablePath(root, sessionID)
    let text: string
    try {
      text = await readFile(path, "utf8")
    } catch (error) {
      if (isMissing(error)) return { error: "The portable file was not found" }
      return { error: errorText(error) }
    }

    const decoded = decodePortable(text)
    if (!decoded.file) return { error: decoded.error ?? "The portable file is invalid" }
    if (decoded.file.data.info.id !== sessionID) {
      return { error: "The session ID in the file does not match the file name" }
    }

    return { data: decoded.file.data }
  }

  async function write(data: PortableTransfer, options: WriteOptions = {}): Promise<PortableWrite> {
    const checked = validateTransfer(data)
    const path = portablePath(root, checked.info.id)
    const existing = await existingEntry(path, checked.info.id)

    if (existing && !options.force) {
      if (options.createOnly) {
        throw new Error("A portable file already exists. Run /portable again")
      }
      if (existing.status === "invalid") {
        throw new Error("The portable file is invalid. Resolve it before saving over it")
      }
      if (
        options.expectedUpdatedAt !== undefined &&
        existing.updatedAt !== options.expectedUpdatedAt
      ) {
        throw new Error("The portable file changed since it was read. Run /portable again")
      }
    }

    const output = options.anonymize
      ? anonymizePortable(checked, { home, workspace: root })
      : checked

    await mkdir(directory, { recursive: true })
    const temp = `${path}.tmp`
    await writeFile(temp, encodePortable(output), "utf8")
    // copyFile replaces the destination on Windows, unlike rename, and keeps
    // the complete temporary file until the copy is done.
    await copyFile(temp, path)
    await rm(temp, { force: true }).catch(() => {})
    cache.delete(path)
    return { path }
  }

  async function remove(sessionID: string, options: RemoveOptions = {}): Promise<PortableRemove> {
    const path = portablePath(root, sessionID)
    const existing = await existingEntry(path, sessionID)
    if (!existing) return { removed: false }

    if (
      existing.status === "ok" &&
      options.expectedUpdatedAt !== undefined &&
      existing.updatedAt !== options.expectedUpdatedAt
    ) {
      throw new Error("The portable file changed since it was read. Run /portable again")
    }

    await rm(path, { force: true })
    cache.delete(path)
    return { removed: true }
  }

  async function existingEntry(
    path: string,
    sessionID: string,
  ): Promise<PortableEntry | undefined> {
    try {
      await stat(path)
      return await readEntry(path, sessionID)
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
  }

  async function recovery(data: PortableTransfer): Promise<PortableRecovery> {
    const checked = validateTransfer(data)
    const directory = recoveryDirectory()
    await mkdir(directory, { recursive: true })

    const path = join(directory, `${checked.info.id}-${Date.now()}.json`)
    await writeFile(path, encodeRecovery(checked), "utf8")
    return { path }
  }

  async function cleanup(path: string): Promise<void> {
    const directory = resolve(recoveryDirectory())
    const target = resolve(path)
    if (!target.startsWith(`${directory}${sep}`)) return
    await rm(target, { force: true })
  }

  async function removeOldTemp(path: string): Promise<void> {
    try {
      const info = await stat(path)
      if (Date.now() - info.mtimeMs > TEMP_AGE_MS) await rm(path, { force: true })
    } catch {
      // A concurrent write already renamed or removed the temporary file.
    }
  }

  return { scan, read, write, remove, recovery, cleanup }
}

function recoveryDirectory(): string {
  return join(tmpdir(), "opencode-tweaks", "portable-recovery")
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

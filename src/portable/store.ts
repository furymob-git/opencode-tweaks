import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"
import { anonymizePortable } from "./anonymize"
import { decodeContainer, encodeContainer } from "./container"
import {
  decodePortable,
  encodeRecovery,
  isSessionID,
  legacyPortablePath,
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
  /** True when the file is encrypted and no password was supplied. */
  readonly locked?: boolean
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
  /** Overwrites a file that is not valid, after the user chose to keep the local copy. */
  readonly force?: boolean
  /** Refuses to write when the file already exists, for a first export. */
  readonly createOnly?: boolean
  /** Refuses to write when the file changed since this timestamp was read. */
  readonly expectedUpdatedAt?: number
  /** Replaces the workspace and home directories before encoding. */
  readonly anonymize?: boolean
  /** Encrypts the file with this password. It is never stored. */
  readonly password?: string
}

export interface RekeyOptions {
  /** Replaces paths while writing the new container. */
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
  read(sessionID: string, password?: string): Promise<PortableRead>
  verify(sessionID: string, password?: string): Promise<boolean>
  write(data: PortableTransfer, options?: WriteOptions): Promise<PortableWrite>
  rekey(
    sessionID: string,
    currentPassword: string | undefined,
    nextPassword: string | undefined,
    options?: RekeyOptions,
  ): Promise<PortableWrite>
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
const BINARY_SUFFIX = ".portable"
const LEGACY_SUFFIX = ".json"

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

    const files = new Map<string, { binary?: string; legacy?: string }>()
    for (const name of names) {
      const path = join(directory, name)
      if (name.endsWith(`${BINARY_SUFFIX}.tmp`) || name.endsWith(`${LEGACY_SUFFIX}.tmp`)) {
        await removeOldTemp(path)
        continue
      }

      if (name.endsWith(BINARY_SUFFIX)) {
        const sessionID = name.slice(0, -BINARY_SUFFIX.length)
        if (!isSessionID(sessionID)) continue
        files.set(sessionID, { ...files.get(sessionID), binary: path })
        continue
      }

      if (name.endsWith(LEGACY_SUFFIX)) {
        const sessionID = name.slice(0, -LEGACY_SUFFIX.length)
        if (!isSessionID(sessionID)) continue
        files.set(sessionID, { ...files.get(sessionID), legacy: path })
      }
    }

    const entries: PortableEntry[] = []
    for (const [sessionID, paths] of files) {
      const binary = paths.binary
      const path = binary ?? paths.legacy
      if (!path) continue
      entries.push(await readEntry(path, sessionID, !binary))
    }

    entries.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))
    return { directory, entries }
  }

  async function readEntry(
    path: string,
    sessionID: string,
    legacy: boolean,
  ): Promise<PortableEntry> {
    const info = await stat(path)
    const cached = cache.get(path)
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      return cached.entry
    }

    const entry = await parseEntry(path, sessionID, info.size, legacy)
    cache.set(path, { mtimeMs: info.mtimeMs, size: info.size, entry })
    return entry
  }

  async function parseEntry(
    path: string,
    sessionID: string,
    size: number,
    legacy: boolean,
  ): Promise<PortableEntry> {
    const invalid = (error: string): PortableEntry => ({
      sessionID,
      title: sessionID,
      updatedAt: 0,
      size,
      path,
      status: "invalid",
      error,
    })

    let buffer: Buffer
    try {
      buffer = await readFile(path)
    } catch (error) {
      return invalid(errorText(error))
    }

    if (legacy) {
      const decoded = decodePortable(buffer.toString("utf8"))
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

    const decoded = await decodeContainer(buffer)
    if (decoded.locked) {
      return {
        sessionID,
        title: "Locked portable",
        updatedAt: decoded.updatedAt ?? 0,
        size,
        path,
        status: "ok",
        locked: true,
      }
    }
    if (!decoded.data) return invalid(decoded.error ?? "The portable file is invalid")
    if (decoded.data.info.id !== sessionID) {
      return invalid("The session ID in the file does not match the file name")
    }

    return {
      sessionID,
      title: portableTitle(decoded.data.info),
      updatedAt: decoded.data.info.time.updated,
      size,
      path,
      status: "ok",
    }
  }

  async function read(sessionID: string, password?: string): Promise<PortableRead> {
    const binary = portablePath(root, sessionID)
    const legacy = legacyPortablePath(root, sessionID)

    let buffer: Buffer
    let path = binary
    try {
      buffer = await readFile(binary)
    } catch (error) {
      if (!isMissing(error)) return { error: errorText(error) }
      path = legacy
      try {
        buffer = await readFile(legacy)
      } catch (legacyError) {
        if (isMissing(legacyError)) return { error: "The portable file was not found" }
        return { error: errorText(legacyError) }
      }
    }

    if (path === legacy) {
      const decoded = decodePortable(buffer.toString("utf8"))
      if (!decoded.file) return { error: decoded.error ?? "The portable file is invalid" }
      if (decoded.file.data.info.id !== sessionID) {
        return { error: "The session ID in the file does not match the file name" }
      }
      return { data: decoded.file.data }
    }

    const decoded = await decodeContainer(buffer, { password })
    if (decoded.locked) return { locked: true }
    if (!decoded.data) return { error: decoded.error ?? "The portable file is invalid" }
    if (decoded.data.info.id !== sessionID) {
      return { error: "The session ID in the file does not match the file name" }
    }
    return { data: decoded.data }
  }

  async function verify(sessionID: string, password?: string): Promise<boolean> {
    const result = await read(sessionID, password)
    return result.data !== undefined
  }

  async function write(data: PortableTransfer, options: WriteOptions = {}): Promise<PortableWrite> {
    const checked = validateTransfer(data)
    const path = portablePath(root, checked.info.id)
    const legacy = legacyPortablePath(root, checked.info.id)
    const nextExisting = await existingEntry(path, checked.info.id, false)
    const legacyExisting = await existingEntry(legacy, checked.info.id, true)
    const existing = nextExisting ?? legacyExisting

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

    if (nextExisting?.locked && options.password === undefined) {
      throw new Error("The portable file is locked. Enter its password before saving")
    }

    if (nextExisting?.locked && options.password !== undefined) {
      const check = await read(checked.info.id, options.password)
      if (!check.data) throw new Error(check.error ?? "Wrong password or damaged portable file")
    }

    const output = options.anonymize
      ? anonymizePortable(checked, { home, workspace: root })
      : checked
    const encoded = await encodeContainer(output, { password: options.password })

    await mkdir(directory, { recursive: true })
    const temp = `${path}.tmp`
    await writeFile(temp, encoded)
    // copyFile replaces the destination on Windows, unlike rename, and keeps
    // the complete temporary file until the copy is done.
    await copyFile(temp, path)
    await rm(temp, { force: true }).catch(() => {})
    if (legacyExisting) await rm(legacy, { force: true }).catch(() => {})
    cache.delete(path)
    cache.delete(legacy)
    return { path }
  }

  async function rekey(
    sessionID: string,
    currentPassword: string | undefined,
    nextPassword: string | undefined,
    options: RekeyOptions = {},
  ): Promise<PortableWrite> {
    const result = await read(sessionID, currentPassword)
    if (result.locked) throw new Error("The portable file is locked. Enter its password first")
    if (!result.data) throw new Error(result.error ?? "The portable file was not found")

    const path = portablePath(root, sessionID)
    const legacy = legacyPortablePath(root, sessionID)
    const output = options.anonymize
      ? anonymizePortable(result.data, { home, workspace: root })
      : result.data
    const encoded = await encodeContainer(output, { password: nextPassword })

    await mkdir(directory, { recursive: true })
    const temp = `${path}.tmp`
    await writeFile(temp, encoded)
    await copyFile(temp, path)
    await rm(temp, { force: true }).catch(() => {})
    await rm(legacy, { force: true }).catch(() => {})
    cache.delete(path)
    cache.delete(legacy)
    return { path }
  }

  async function remove(sessionID: string, options: RemoveOptions = {}): Promise<PortableRemove> {
    const paths = [portablePath(root, sessionID), legacyPortablePath(root, sessionID)]
    const entries = await Promise.all(
      paths.map(async (path, index) => existingEntry(path, sessionID, index === 1)),
    )
    const existing = entries.filter((entry): entry is PortableEntry => entry !== undefined)
    if (existing.length === 0) return { removed: false }

    if (
      options.expectedUpdatedAt !== undefined &&
      existing.some(
        (entry) => entry.status === "ok" && entry.updatedAt !== options.expectedUpdatedAt,
      )
    ) {
      throw new Error("The portable file changed since it was read. Run /portable again")
    }

    await Promise.all(paths.map((path) => rm(path, { force: true })))
    for (const path of paths) cache.delete(path)
    return { removed: true }
  }

  async function existingEntry(
    path: string,
    sessionID: string,
    legacy: boolean,
  ): Promise<PortableEntry | undefined> {
    try {
      await stat(path)
      return await readEntry(path, sessionID, legacy)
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

  return { scan, read, verify, write, rekey, remove, recovery, cleanup }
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

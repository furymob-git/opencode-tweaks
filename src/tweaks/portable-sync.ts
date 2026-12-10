import type { Context } from "@opencode/plugin/tui/context"
import { createEffect, createRoot, on } from "solid-js"
import type { PortableEntry, PortableTransfer } from "../portable/format"
import { trimToLastSummary } from "../portable/history"
import { decideSync, nextState, type SyncDecision, type SyncState } from "../portable/sync"
import { errorText } from "../quota/format"
import { Portable } from "../rpc"
import { portableSetting, portableTweak } from "./portable"
import { markPortableTitle, unmarkPortableTitle } from "./portable-title"
import type { SettingsStore } from "./settings"

export interface PortableRow {
  readonly entry: PortableEntry
  /** Workspace root that holds the .opencode/portable file. */
  readonly directory: string
  /** Local conversation this portable copy was made from, when this PC knows it. */
  readonly originID?: string
  readonly localUpdatedAt?: number
  readonly status: SyncDecision | "invalid"
}

export interface PortableScanView {
  readonly directory: string
  readonly rows: readonly PortableRow[]
}

export interface PortableSyncResult {
  readonly scan: PortableScanView
  readonly imported: number
  readonly pushed: number
  readonly updated: number
  readonly conflicts: number
  readonly errors: readonly string[]
}

export interface PortableActionResult {
  readonly path?: string
  readonly warning?: string
  readonly sessionID?: string
}

export interface PortableController {
  scan(): Promise<PortableScanView>
  sync(): Promise<PortableSyncResult>
  make(sessionID: string, password?: string): Promise<PortableActionResult>
  unmake(row: PortableRow): Promise<PortableActionResult>
  push(row: PortableRow, force?: boolean, password?: string): Promise<PortableActionResult>
  pull(row: PortableRow, password?: string): Promise<PortableActionResult>
  keepBoth(row: PortableRow, password?: string): Promise<PortableActionResult>
  importEntry(row: PortableRow, password?: string): Promise<PortableActionResult>
  /** A portable copy this PC made from the local conversation, if the file is still there. */
  copyOf(sessionID: string): string | undefined
  /** True when this portable copy has a local conversation on this PC. */
  hasLocal(row: PortableRow): Promise<boolean>
  /** Fork a portable conversation into a local copy, without switching tabs. */
  keepLocal(row: PortableRow): Promise<PortableActionResult>
  /** Merge a portable copy into its local conversation, or delete it when none exists. */
  makeLocal(row: PortableRow): Promise<PortableActionResult>
  /** The password this TUI can use for a row, from memory or the Windows vault. */
  password(row: PortableRow): Promise<string | undefined>
  isUnlocked(sessionID: string): boolean
  /** True when this TUI can reuse a password, in memory or across restarts. */
  remembersPassword(): boolean
  unlock(sessionID: string, password: string): Promise<boolean>
  rekey(
    sessionID: string,
    currentPassword: string | undefined,
    nextPassword: string | undefined,
  ): Promise<void>
  forget(sessionID: string): void
  open(sessionID: string): void
  dispose(): void
}

type TransferResponse = {
  readonly data?: PortableTransfer
  readonly locked?: boolean
  readonly error?: string
}

type ImportInput = Parameters<Context["client"]["experimental"]["session"]["import"]>[0]
type SessionFork = Awaited<ReturnType<Context["client"]["session"]["fork"]>>

/**
 * The TUI half of portable conversations: it owns the native export/import
 * calls, the sync state, and the tab placement. File access stays behind the
 * Portable RPC so the server remains the only part that touches the workspace.
 */
export function startPortable(context: Context, store: SettingsStore): PortableController {
  const [syncState, updateSyncState] = context.storage.store<Record<string, SyncState>>(
    "portable-sync",
    { initial: {} },
  )
  // A portable conversation is a copy of a local one. The mapping stays on this
  // PC: another machine imports the portable file without a local origin.
  const [origins, updateOrigins] = context.storage.store<Record<string, string>>(
    "portable-origins",
    { initial: {} },
  )
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const viewTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const waits = new Set<{
    readonly timer: ReturnType<typeof setTimeout>
    readonly resolve: () => void
  }>()
  const busy = new Set<string>()
  const warned = new Set<string>()
  // A password stays in memory for this TUI only. The Windows vault is the
  // only other place it can live, and it is always reached through the RPC.
  const unlocked = new Map<string, string>()
  const vaultCache = new Map<string, string | null>()
  let vaultAvailable: boolean | undefined
  // Session IDs whose file this TUI has seen. A rename comes from the server,
  // so this set tells the title handler which titles are allowed to carry the
  // marker without scanning the workspace on every rename.
  const portableIDs = new Set<string>()
  let disposed = false

  const setting = (id: string) => store.read(portableTweak, portableSetting(id)).value
  const enabled = () => setting("enabled") === true
  const startup = () => setting("startup") === true
  const auto = () => setting("auto") === true
  const autoUpdate = () => setting("autoUpdate") === true
  const anonymize = () => setting("anonymize") === true
  const sinceSummary = () => setting("sinceSummary") === true
  const keepUnlocked = () => setting("keepUnlocked") === true
  const vaultOn = () => setting("vault") === true
  const markerOn = () => setting("marker") === true
  const tabsSetting = () => setting("tabs") === true
  const tabsOn = () => tabsSetting() && context.ui.tabs.enabled()
  // Portable files belong to the workspace the TUI is showing. An RPC without
  // a location reaches the server's default location, which is not the project.
  const workspaceLocation = () => ({ directory: context.data.location.default().directory })

  function toast(variant: "info" | "success" | "warning" | "error", message: string): void {
    context.ui.toast.show({ variant, title: "Portable", message })
  }

  function warnOnce(key: string, message: string): void {
    if (warned.has(key)) return
    warned.add(key)
    toast("warning", message)
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const entry = {
        resolve,
        timer: setTimeout(() => {
          waits.delete(entry)
          resolve()
        }, ms),
      }
      waits.add(entry)
    })
  }

  function isUnavailable(error: unknown): boolean {
    const text = errorText(error).toLowerCase()
    return text.includes("rpc is unavailable") || text.includes("rpc.unavailable")
  }

  /**
   * The TUI can start and call `/portable` before the server has registered the
   * plugin. Only that transient state is retried; every other error is passed
   * through at once.
   */
  async function rpcReady<Value>(action: () => Promise<Value>): Promise<Value> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await action()
      } catch (error) {
        if (disposed || attempt >= 4 || !isUnavailable(error)) throw error
        await wait(250 * 2 ** attempt)
        if (disposed) throw error
      }
    }
  }

  async function vaultUsable(): Promise<boolean> {
    if (!vaultOn()) return false
    if (vaultAvailable !== undefined) return vaultAvailable

    try {
      const result = (await rpcReady(() =>
        context.client.rpc(Portable).vaultAvailable({}, { location: workspaceLocation() }),
      )) as { available: boolean }
      vaultAvailable = result.available
    } catch {
      vaultAvailable = false
    }
    return vaultAvailable
  }

  async function vaultPassword(sessionID: string): Promise<string | undefined> {
    if (!vaultOn()) return undefined
    if (vaultCache.has(sessionID)) return vaultCache.get(sessionID) ?? undefined
    if (!(await vaultUsable())) return undefined

    try {
      const result = (await rpcReady(() =>
        context.client.rpc(Portable).vaultGet({ sessionID }, { location: workspaceLocation() }),
      )) as { password?: string }
      const password = result.password
      vaultCache.set(sessionID, password ?? null)
      return password
    } catch {
      vaultCache.set(sessionID, null)
      return undefined
    }
  }

  async function passwordFor(sessionID: string): Promise<string | undefined> {
    return unlocked.get(sessionID) ?? (await vaultPassword(sessionID))
  }

  async function rememberPassword(sessionID: string, password: string): Promise<void> {
    if (keepUnlocked()) unlocked.set(sessionID, password)
    else unlocked.delete(sessionID)

    if (!vaultOn()) {
      // A password changed while the vault is off must not leave the previous
      // one behind for the next time the vault is enabled.
      forgetVault(sessionID)
      return
    }
    if (!(await vaultUsable())) return
    vaultCache.set(sessionID, password)

    try {
      const result = (await rpcReady(() =>
        context.client
          .rpc(Portable)
          .vaultSet({ sessionID, password }, { location: workspaceLocation() }),
      )) as { stored: boolean }
      if (!result.stored) {
        warnOnce(
          `vault:${sessionID}`,
          "The password could not be stored in the Windows Credential Manager",
        )
      }
    } catch {
      warnOnce(
        `vault:${sessionID}`,
        "The password could not be stored in the Windows Credential Manager",
      )
    }
  }

  function forgetVault(sessionID: string): void {
    vaultCache.set(sessionID, null)
    if (vaultAvailable === false) return
    void rpcReady(() =>
      context.client.rpc(Portable).vaultRemove({ sessionID }, { location: workspaceLocation() }),
    ).catch(() => {})
  }

  async function unlock(sessionID: string, password: string): Promise<boolean> {
    const result = (await rpcReady(() =>
      context.client
        .rpc(Portable)
        .verify({ sessionID, password }, { location: workspaceLocation() }),
    )) as { ok: boolean }

    if (result.ok) await rememberPassword(sessionID, password)
    return result.ok
  }

  function isUnlocked(sessionID: string): boolean {
    if (unlocked.has(sessionID)) return true
    const cached = vaultCache.get(sessionID)
    return vaultOn() && cached !== undefined && cached !== null
  }

  function remembersPassword(): boolean {
    return keepUnlocked() || vaultOn()
  }

  function forget(sessionID: string): void {
    unlocked.delete(sessionID)
    forgetVault(sessionID)
  }

  async function rekey(
    sessionID: string,
    currentPassword: string | undefined,
    nextPassword: string | undefined,
  ): Promise<void> {
    const secret = currentPassword ?? (await passwordFor(sessionID))
    await rpcReady(() =>
      context.client.rpc(Portable).rekey(
        {
          sessionID,
          currentPassword: secret,
          nextPassword,
          anonymize: anonymize(),
        },
        { location: workspaceLocation() },
      ),
    )

    if (nextPassword) await rememberPassword(sessionID, nextPassword)
    else {
      unlocked.delete(sessionID)
      forgetVault(sessionID)
    }
  }

  /**
   * Tabs and session lists read the session title, so the marker is a real
   * prefix on this PC. It is best-effort: losing it must never fail a sync.
   */
  async function applyTitle(sessionID: string, marked = markerOn()): Promise<void> {
    const session = context.data.session.get(sessionID)
    if (!session || session.parentID) return

    const next = marked ? markPortableTitle(session.title) : unmarkPortableTitle(session.title)
    if (!next || next === session.title) return

    try {
      await context.client.session.update({ sessionID, title: next })
    } catch {
      // The marker is cosmetic; the portable file is still valid.
    }
  }

  async function applyTitles(view: PortableScanView, marked = markerOn()): Promise<void> {
    for (const row of view.rows) {
      if (row.status === "invalid") continue
      await applyTitle(row.entry.sessionID, marked)
    }
  }

  /** Reapplies the marker after the setting changes, without waiting for a sync. */
  async function applyMarkers(marked: boolean): Promise<void> {
    if (disposed) return
    try {
      const view = await scan()
      if (disposed || markerOn() !== marked) return
      await applyTitles(view, marked)
    } catch (error) {
      if (!disposed) warnOnce("marker", errorText(error))
    }
  }

  function baseTitle(title: string | undefined): string {
    return unmarkPortableTitle(title)?.trim() || "Untitled conversation"
  }

  async function scan(): Promise<PortableScanView> {
    const result = (await rpcReady(() =>
      context.client.rpc(Portable).scan({}, { location: workspaceLocation() }),
    )) as {
      directory: string
      entries: PortableEntry[]
    }

    const entries = result.entries ?? []
    portableIDs.clear()
    for (const entry of entries) {
      if (entry.status !== "invalid") portableIDs.add(entry.sessionID)
    }

    // A file that is gone no longer has an origin mapping. Keep invalid files:
    // their portable copy still exists, even when it cannot be read right now.
    const present = new Set(entries.map((entry) => entry.sessionID))
    const stale = Object.keys(origins).filter((id) => !present.has(id))
    if (stale.length > 0) {
      await updateOrigins((draft) => {
        for (const id of stale) delete draft[id]
      })
    }

    const rows = entries.map<PortableRow>((entry) => {
      if (entry.status === "invalid") {
        return {
          entry,
          directory: result.directory,
          originID: origins[entry.sessionID],
          status: "invalid",
        }
      }
      const local = context.data.session.get(entry.sessionID)
      return {
        entry,
        directory: result.directory,
        originID: origins[entry.sessionID],
        localUpdatedAt: local?.time.updated,
        status: decideSync({
          state: syncState[entry.sessionID],
          fileUpdatedAt: entry.updatedAt,
          localUpdatedAt: local?.time.updated,
        }),
      }
    })

    return { directory: result.directory, rows }
  }

  async function exportSession(sessionID: string, trim = true): Promise<PortableTransfer> {
    // Sanitizing replaces titles, text, paths, attachments, and IDs with
    // placeholders, so the file could not be reopened as a conversation.
    // Portable files rely on password encryption and path anonymization.
    const exported = (await context.client.experimental.session.export({
      sessionID,
      sanitize: false,
    })) as unknown as PortableTransfer
    const data = trim && sinceSummary() ? trimToLastSummary(exported) : exported

    // A portable copy must stand alone. A fork points at the local conversation
    // it came from, which does not exist on the other PC.
    const info = { ...data.info, fork: undefined }

    // The marker belongs to this PC's display setting, never to the shared
    // file. Two machines can then differ without rewriting each other's titles.
    const title = unmarkPortableTitle(info.title)
    if (title === info.title) return { ...data, info }
    return { ...data, info: { ...info, title } }
  }

  async function importSession(
    data: PortableTransfer,
    directory = workspaceLocation().directory,
    sessionID?: string,
    marked = markerOn(),
    register = true,
  ): Promise<string> {
    // The portable file belongs to the workspace that holds it. Asking the
    // server for its default location can resolve to the process home
    // directory, which would reopen the conversation under `~`.
    const location = await context.client.location.get({ location: { directory } })
    const input = {
      info: {
        ...data.info,
        id: sessionID ?? data.info.id,
        projectID: location.project.id,
        location: { directory: location.directory },
        fork: undefined,
      },
      messages: [...data.messages],
      location: { directory: location.directory },
    }

    const imported = await context.client.experimental.session.import(
      input as unknown as ImportInput,
    )
    // The import creates the transcript in one call, so the message store has
    // not received the usual per-message events yet. Drop any stale cache and
    // load it before opening the tab, or the conversation renders empty until
    // OpenCode restarts.
    context.data.session.invalidate(imported.id)
    context.data.session.message.invalidate(imported.id)
    await context.data.session.sync(imported.id)
    await context.data.session.message.sync(imported.id).catch(() => {})
    if (register) portableIDs.add(imported.id)
    await applyTitle(imported.id, marked)
    return imported.id
  }

  async function exclusive<Value>(sessionID: string, action: () => Promise<Value>): Promise<Value> {
    if (busy.has(sessionID)) throw new Error("This conversation is already being synced")
    busy.add(sessionID)
    try {
      return await action()
    } finally {
      busy.delete(sessionID)
    }
  }

  function closeTab(sessionID: string): void {
    if (context.ui.tabs.enabled()) context.ui.tabs.close(sessionID)
  }

  function openInTab(sessionID: string, pin = false): void {
    if (tabsOn()) {
      context.ui.tabs.open(sessionID)
      if (pin) context.ui.tabs.move(sessionID, 0)
      context.ui.tabs.focus(sessionID)
      return
    }
    context.ui.router.navigate({ type: "session", sessionID })
  }

  /**
   * A session cannot be deleted while it is the current route. Close its tab
   * and step home first; the caller reopens it after the replacement. Returns
   * whether the session was the current route, so a silent update can put the
   * reader back on it.
   */
  function prepareReplace(sessionID: string): boolean {
    closeTab(sessionID)
    const route = context.ui.router.current()
    if (route.type !== "session" || route.sessionID !== sessionID) return false

    context.ui.router.navigate({ type: "home" })
    return true
  }

  function copyOf(sessionID: string): string | undefined {
    for (const [portableID, origin] of Object.entries(origins)) {
      if (origin === sessionID) return portableID
    }
    return undefined
  }

  /** Resolve a local conversation even when the TUI cache has not loaded it yet. */
  async function hasLocalSession(sessionID: string): Promise<boolean> {
    if (context.data.session.get(sessionID)) return true
    await context.data.session.sync(sessionID).catch(() => {})
    return context.data.session.get(sessionID) !== undefined
  }

  async function hasLocal(row: PortableRow): Promise<boolean> {
    const originID = origins[row.entry.sessionID]
    return originID ? hasLocalSession(originID) : false
  }

  async function make(sessionID: string, password?: string): Promise<PortableActionResult> {
    return exclusive(sessionID, async () => {
      const session = context.data.session.get(sessionID)
      if (!session) throw new Error("The conversation is not loaded")
      if (session.parentID) throw new Error("Only root conversations can be portable")
      if (context.data.session.status(sessionID) === "running") {
        throw new Error("Wait for the conversation to finish before making it portable")
      }

      const existing = copyOf(sessionID)
      if (existing) {
        if (!context.data.session.get(existing)) {
          throw new Error(
            "This conversation already has a portable copy. Import it from /portable first",
          )
        }
        openInTab(existing, true)
        if (tabsOn()) closeTab(sessionID)
        return {
          sessionID: existing,
          warning: "This conversation already has a portable copy.",
        }
      }

      let fork: SessionFork
      try {
        fork = await context.client.session.fork({ sessionID })
      } catch (error) {
        if (/forkempty|empty/i.test(errorText(error))) {
          throw new Error("Send at least one message before making this conversation portable")
        }
        throw error
      }

      const portableID = fork.id
      let written: { path: string } | undefined
      let data: PortableTransfer | undefined

      try {
        await context.data.session.sync(portableID)
        await context.data.session.message.sync(portableID).catch(() => {})
        const title = baseTitle(session.title)
        await context.client.session.update({
          sessionID: portableID,
          title: markerOn() ? (markPortableTitle(title) ?? title) : title,
        })
        await context.data.session.sync(portableID).catch(() => {})

        data = await exportSession(portableID)
        written = (await context.client.rpc(Portable).write(
          {
            data,
            createOnly: true,
            anonymize: anonymize(),
            password,
          },
          { location: workspaceLocation() },
        )) as { path: string }
        const updatedAt = data.info.time.updated

        await updateOrigins((draft) => {
          draft[portableID] = sessionID
        })
        if (password) await rememberPassword(portableID, password)
        portableIDs.add(portableID)
        await updateSyncState((draft) => {
          draft[portableID] = nextState(updatedAt, updatedAt)
        })

        openInTab(portableID, true)
        if (tabsOn()) closeTab(sessionID)

        return { path: written.path, sessionID: portableID }
      } catch (error) {
        await context.client.session.remove({ sessionID: portableID }).catch(() => {})
        if (written && data) {
          await context.client
            .rpc(Portable)
            .remove(
              { sessionID: portableID, expectedUpdatedAt: data.info.time.updated },
              { location: workspaceLocation() },
            )
            .catch(() => {})
        }
        throw error
      }
    })
  }

  async function forgetPortable(sessionID: string, unmarkTitle: boolean): Promise<void> {
    await updateSyncState((draft) => {
      delete draft[sessionID]
    })
    await updateOrigins((draft) => {
      delete draft[sessionID]
    })
    portableIDs.delete(sessionID)
    unlocked.delete(sessionID)
    forgetVault(sessionID)
    if (unmarkTitle) await applyTitle(sessionID, false)
  }

  async function unmake(row: PortableRow): Promise<PortableActionResult> {
    return exclusive(row.entry.sessionID, async () => {
      const result = (await context.client.rpc(Portable).remove(
        {
          sessionID: row.entry.sessionID,
          expectedUpdatedAt: row.entry.updatedAt,
        },
        { location: workspaceLocation() },
      )) as { removed: boolean }

      await forgetPortable(row.entry.sessionID, true)
      return {
        warning: result.removed ? undefined : "There was no portable file to remove",
      }
    })
  }

  async function push(
    row: PortableRow,
    force = false,
    password?: string,
  ): Promise<PortableActionResult> {
    return exclusive(row.entry.sessionID, async () => {
      const data = await exportSession(row.entry.sessionID)
      const secret = password ?? (await passwordFor(row.entry.sessionID))
      const written = (await context.client.rpc(Portable).write(
        {
          data,
          force,
          expectedUpdatedAt: force ? undefined : row.entry.updatedAt,
          anonymize: anonymize(),
          password: secret,
        },
        { location: workspaceLocation() },
      )) as { path: string }

      await updateSyncState((draft) => {
        draft[row.entry.sessionID] = nextState(data.info.time.updated, data.info.time.updated)
      })
      return { path: written.path }
    })
  }

  /**
   * The TUI session cache can still be filling when the startup sync runs, so
   * a session that is already on this PC can look missing. The server is the
   * authority; importing an existing session would fail with a conflict.
   */
  async function existsOnServer(sessionID: string): Promise<boolean> {
    try {
      await context.client.session.get({ sessionID })
      return true
    } catch {
      return false
    }
  }

  async function importEntry(row: PortableRow, password?: string): Promise<PortableActionResult> {
    return exclusive(row.entry.sessionID, async () => {
      if (await existsOnServer(row.entry.sessionID)) {
        await context.data.session.sync(row.entry.sessionID).catch(() => {})
        throw new Error(
          "This conversation already exists on this PC. Run /portable again to see its state",
        )
      }

      const secret = password ?? (await passwordFor(row.entry.sessionID))
      const file = (await context.client.rpc(Portable).read(
        {
          sessionID: row.entry.sessionID,
          password: secret,
        },
        { location: workspaceLocation() },
      )) as TransferResponse
      if (file.locked) throw new Error("This portable file is locked. Enter its password first")
      if (!file.data) {
        if (file.error?.toLowerCase().includes("wrong password")) forget(row.entry.sessionID)
        throw new Error(file.error ?? "The portable file could not be read")
      }

      const imported = await importSession(file.data, row.directory)
      const updatedAt = file.data.info.time.updated
      const localUpdatedAt = context.data.session.get(imported)?.time.updated ?? updatedAt
      await updateSyncState((draft) => {
        draft[imported] = nextState(updatedAt, localUpdatedAt)
      })
      openInTab(imported, true)
      return { sessionID: imported }
    })
  }

  function assertReplaceable(sessionID: string): void {
    if (context.data.session.status(sessionID) === "running") {
      throw new Error("Wait for the conversation to finish before replacing it")
    }
    if (context.data.session.family(sessionID).length > 1) {
      throw new Error(
        "This conversation has subagent sessions, so it cannot be replaced automatically",
      )
    }
  }

  function reopenAfterPull(sessionID: string, focus: boolean): void {
    if (focus) {
      openInTab(sessionID, true)
      return
    }
    if (!context.ui.tabs.enabled()) return
    context.ui.tabs.open(sessionID)
    if (tabsOn()) context.ui.tabs.move(sessionID, 0)
  }

  async function pull(row: PortableRow, password?: string): Promise<PortableActionResult> {
    return replaceFromFile(row, password, true)
  }

  async function replaceFromFile(
    row: PortableRow,
    password: string | undefined,
    focus: boolean,
  ): Promise<PortableActionResult> {
    const id = row.entry.sessionID
    const session = context.data.session.get(id)
    if (!session) return importEntry(row, password)

    return exclusive(id, async () => {
      assertReplaceable(id)
      const wasCurrent = prepareReplace(id)

      try {
        // The recovery copy keeps the full local transcript, not the trimmed
        // export that a portable file carries.
        const local = await exportSession(id, false)
        const secret = password ?? (await passwordFor(id))
        const file = (await context.client.rpc(Portable).read(
          {
            sessionID: id,
            password: secret,
          },
          { location: workspaceLocation() },
        )) as TransferResponse
        if (file.locked) throw new Error("This portable file is locked. Enter its password first")
        if (!file.data) {
          if (file.error?.toLowerCase().includes("wrong password")) forget(id)
          throw new Error(file.error ?? "The portable file could not be read")
        }
        const updatedAt = file.data.info.time.updated

        const recovery = (await context.client.rpc(Portable).recovery(
          {
            data: local,
          },
          { location: workspaceLocation() },
        )) as { path: string }

        let removed = false
        try {
          await context.client.session.remove({ sessionID: id })
          removed = true
          await importSession(file.data, row.directory)
        } catch (error) {
          if (!removed) {
            throw new Error(
              `The conversation could not be replaced. Recovery file: ${recovery.path}. ${errorText(error)}`,
            )
          }
          try {
            await importSession(local, row.directory)
          } catch {
            throw new Error(
              `The repository version could not be imported and the local copy could not be restored. Recovery file: ${recovery.path}. ${errorText(error)}`,
            )
          }
          throw new Error(
            `The repository version could not be imported. The local copy was restored. ${errorText(error)}`,
          )
        }

        // The conversation is back; a leftover recovery file is harmless.
        await context.client
          .rpc(Portable)
          .cleanup({ path: recovery.path }, { location: workspaceLocation() })
          .catch(() => {})
        const localUpdatedAt = context.data.session.get(id)?.time.updated ?? updatedAt
        await updateSyncState((draft) => {
          draft[id] = nextState(updatedAt, localUpdatedAt)
        })
        reopenAfterPull(id, focus || wasCurrent)
        return { sessionID: id }
      } catch (error) {
        if (context.data.session.get(id)) reopenAfterPull(id, focus || wasCurrent)
        throw error
      }
    })
  }

  async function keepBoth(row: PortableRow, password?: string): Promise<PortableActionResult> {
    const session = context.data.session.get(row.entry.sessionID)
    if (!session) throw new Error("The conversation is not loaded")
    assertReplaceable(row.entry.sessionID)

    const title = baseTitle(session.title)
    const fork = await context.client.session.fork({ sessionID: row.entry.sessionID })
    try {
      await context.client.session.update({
        sessionID: fork.id,
        title: `${title} (local copy)`,
      })
    } catch {
      // The fork is the copy that matters; its default title is still usable.
    }

    const result = await pull(row, password)
    if (tabsOn()) context.ui.tabs.open(fork.id)
    return {
      ...result,
      warning: `The local copy is now "${title} (local copy)". The original now matches the repository.`,
    }
  }

  async function keepLocal(row: PortableRow): Promise<PortableActionResult> {
    const portableID = row.entry.sessionID
    return exclusive(portableID, async () => {
      const existing = origins[portableID]
      if (existing && (await hasLocalSession(existing))) {
        return {
          sessionID: existing,
          warning: "This portable conversation already has a local copy.",
        }
      }

      const session = context.data.session.get(portableID)
      if (!session) throw new Error("The portable conversation is not loaded on this PC")

      let fork: SessionFork
      try {
        fork = await context.client.session.fork({ sessionID: portableID })
      } catch (error) {
        if (/forkempty|empty/i.test(errorText(error))) {
          throw new Error("This portable conversation has no messages to copy")
        }
        throw error
      }

      try {
        await context.data.session.sync(fork.id)
        await context.data.session.message.sync(fork.id).catch(() => {})
        await context.client.session.update({
          sessionID: fork.id,
          title: baseTitle(session.title),
        })
        await context.data.session.sync(fork.id).catch(() => {})
        await updateOrigins((draft) => {
          draft[portableID] = fork.id
        })
        return { sessionID: fork.id }
      } catch (error) {
        await context.client.session.remove({ sessionID: fork.id }).catch(() => {})
        throw error
      }
    })
  }

  async function restoreLocal(
    sessionID: string,
    transfer: PortableTransfer,
    directory: string,
  ): Promise<void> {
    await context.client.session.remove({ sessionID }).catch(() => {})
    await importSession(transfer, directory, sessionID, false, false).catch(() => {})
  }

  async function makeLocal(row: PortableRow): Promise<PortableActionResult> {
    const portableID = row.entry.sessionID
    return exclusive(portableID, async () => {
      assertReplaceable(portableID)
      const transfer = await exportSession(portableID, false)
      const recovery = (await context.client.rpc(Portable).recovery(
        {
          data: transfer,
        },
        { location: workspaceLocation() },
      )) as { path: string }

      const originID = origins[portableID]
      const hasLocal = originID ? await hasLocalSession(originID) : false

      // No local conversation: the portable copy is the only one. Remove the
      // file first, so a refused removal leaves the tab and session intact.
      if (!originID || !hasLocal) {
        prepareReplace(portableID)
        try {
          await context.client.rpc(Portable).remove(
            {
              sessionID: portableID,
              expectedUpdatedAt: row.entry.updatedAt,
            },
            { location: workspaceLocation() },
          )
        } catch (error) {
          openInTab(portableID, true)
          throw error
        }

        const removed = await context.client.session
          .remove({ sessionID: portableID })
          .then(() => true)
          .catch(() => false)
        await forgetPortable(portableID, !removed)
        if (!removed) {
          openInTab(portableID)
          return {
            warning: `The file was removed, but the portable copy stays as a local conversation. Recovery file: ${recovery.path}`,
          }
        }
        return {
          warning: `The portable copy was deleted. Recovery file: ${recovery.path}`,
        }
      }

      if (originID === portableID) throw new Error("The portable copy points to itself")
      assertReplaceable(originID)

      // The local copy is replaced, so its full transcript goes to a recovery
      // file before anything is removed.
      const localTransfer = await exportSession(originID, false)
      const localRecovery = (await context.client.rpc(Portable).recovery(
        {
          data: localTransfer,
        },
        { location: workspaceLocation() },
      )) as { path: string }

      prepareReplace(originID)
      prepareReplace(portableID)

      // Free both sets of message IDs before importing the portable transcript
      // under the local ID: the import refuses IDs that are still taken by the
      // portable session.
      try {
        await context.client.session.remove({ sessionID: originID })
      } catch (error) {
        openInTab(originID)
        throw new Error(
          `The local copy could not be replaced. Recovery files: ${localRecovery.path}, ${recovery.path}. ${errorText(error)}`,
        )
      }

      try {
        await context.client.session.remove({ sessionID: portableID })
      } catch (error) {
        await restoreLocal(originID, localTransfer, row.directory)
        openInTab(originID)
        throw new Error(
          `The portable copy could not be deleted, so it was not merged. The local copy was restored. Recovery files: ${localRecovery.path}, ${recovery.path}. ${errorText(error)}`,
        )
      }

      try {
        await importSession(transfer, row.directory, originID, false, false)
      } catch (error) {
        await restoreLocal(originID, localTransfer, row.directory)
        openInTab(originID)
        throw new Error(
          `The portable copy could not be merged. The local copy was restored. Recovery files: ${localRecovery.path}, ${recovery.path}. ${errorText(error)}`,
        )
      }

      // The local conversation now holds the portable transcript. Removing the
      // file last means a refused removal can be retried without losing the
      // portable copy: the next scan imports it again.
      try {
        await context.client.rpc(Portable).remove(
          {
            sessionID: portableID,
            expectedUpdatedAt: row.entry.updatedAt,
          },
          { location: workspaceLocation() },
        )
      } catch (error) {
        openInTab(originID)
        return {
          sessionID: originID,
          warning: `The local conversation is up to date, but the portable file could not be removed. ${errorText(error)}`,
        }
      }

      await forgetPortable(portableID, false)
      await context.client
        .rpc(Portable)
        .cleanup({ path: localRecovery.path }, { location: workspaceLocation() })
        .catch(() => {})
      await context.client
        .rpc(Portable)
        .cleanup({ path: recovery.path }, { location: workspaceLocation() })
        .catch(() => {})
      openInTab(originID)
      return { sessionID: originID }
    })
  }

  function ensureTabs(view: PortableScanView): void {
    if (!tabsOn()) return

    let index = 0
    for (const row of view.rows) {
      if (row.status === "invalid") continue
      if (!context.data.session.get(row.entry.sessionID)) continue
      context.ui.tabs.open(row.entry.sessionID)
      context.ui.tabs.move(row.entry.sessionID, index)
      index += 1
    }
  }

  async function warmPasswords(view: PortableScanView): Promise<void> {
    if (!vaultOn()) return
    await Promise.all(
      view.rows.filter((row) => row.entry.locked).map((row) => passwordFor(row.entry.sessionID)),
    )
  }

  async function sync(): Promise<PortableSyncResult> {
    const view = await scan()
    await warmPasswords(view)
    const errors: string[] = []
    let imported = 0
    let pushed = 0
    let updated = 0
    let conflicts = 0

    for (const row of view.rows) {
      const id = row.entry.sessionID

      if (row.status === "invalid") continue
      const password = await passwordFor(id)
      if (row.entry.locked && !password) continue

      if (row.status === "import") {
        try {
          await importEntry(row, password)
          imported += 1
        } catch (error) {
          errors.push(errorText(error))
        }
        continue
      }

      if (row.status === "in-sync") {
        if (!syncState[id]) {
          await updateSyncState((draft) => {
            draft[id] = nextState(row.entry.updatedAt, row.localUpdatedAt ?? row.entry.updatedAt)
          })
        }
        continue
      }

      if (row.status === "push") {
        // A running turn is still changing the transcript; the idle handler
        // exports it once the turn is complete.
        if (context.data.session.status(id) === "running") continue
        try {
          await push(row, false, password)
          pushed += 1
        } catch (error) {
          errors.push(errorText(error))
        }
        continue
      }

      if (row.status === "pull") {
        // A newer file wins over a local copy that did not change since the last
        // sync. A real conflict still goes to the dialog.
        if (!autoUpdate()) {
          conflicts += 1
          continue
        }
        try {
          await replaceFromFile(row, password, false)
          updated += 1
        } catch (error) {
          errors.push(errorText(error))
        }
        continue
      }

      conflicts += 1
    }

    const fresh = await scan()
    await applyTitles(fresh)
    ensureTabs(fresh)
    return { scan: fresh, imported, pushed, updated, conflicts, errors }
  }

  function open(sessionID: string): void {
    if (context.ui.tabs.enabled()) {
      context.ui.tabs.focus(sessionID)
      return
    }
    context.ui.router.navigate({ type: "session", sessionID })
  }

  async function startupSync(): Promise<void> {
    if (disposed || !enabled() || !startup()) return

    const view = await scan()
    await warmPasswords(view)
    for (const row of view.rows) {
      if (disposed) return
      if (row.status === "invalid") continue
      const id = row.entry.sessionID
      const password = await passwordFor(id)
      if (row.entry.locked && !password) continue

      if (row.status === "pull") {
        if (!autoUpdate()) continue
        try {
          await replaceFromFile(row, password, false)
        } catch (error) {
          if (errorText(error).toLowerCase().includes("wrong password")) forget(id)
          warnOnce(`${id}:${errorText(error)}`, errorText(error))
        }
        continue
      }

      if (row.status === "import") {
        // A slow session load can make an existing conversation look missing.
        // Importing it would only conflict, so adopt the server copy instead.
        if (await existsOnServer(id)) {
          await context.data.session.sync(id).catch(() => {})
          continue
        }
        try {
          await importEntry(row, password)
        } catch (error) {
          if (errorText(error).toLowerCase().includes("wrong password")) forget(id)
          warnOnce(`${id}:${errorText(error)}`, errorText(error))
        }
        continue
      }

      if (row.status === "in-sync") {
        if (syncState[id]) continue
        await updateSyncState((draft) => {
          draft[id] = nextState(row.entry.updatedAt, row.localUpdatedAt ?? row.entry.updatedAt)
        })
        continue
      }

      // A turn that ended just before the TUI closed may not have reached the
      // file. Push it now, without ever overwriting a file that moved on.
      if (row.status === "push" && context.data.session.status(id) !== "running") {
        try {
          await push(row, false, password)
        } catch (error) {
          if (errorText(error).toLowerCase().includes("wrong password")) forget(id)
          warnOnce(`${id}:${errorText(error)}`, errorText(error))
        }
      }
    }

    if (disposed) return
    const fresh = await scan()
    if (disposed) return
    await applyTitles(fresh)
    ensureTabs(fresh)
  }

  async function autoExport(sessionID: string): Promise<void> {
    if (!enabled() || !auto()) return
    if (disposed || busy.has(sessionID)) return
    const session = context.data.session.get(sessionID)
    if (!session || session.parentID) return

    try {
      const view = await scan()
      const row = view.rows.find((item) => item.entry.sessionID === sessionID)
      if (!row || row.status === "invalid") return
      const password = await passwordFor(sessionID)
      if (row.entry.locked && !password) {
        warnOnce(`${sessionID}:unlock`, "Unlock this portable file so Auto export can save it")
        return
      }

      // A stop can arrive before the session cache advances its update time.
      // Export anyway when both sides agree, so the latest transcript is saved.
      if (row.status === "in-sync" || row.status === "push") {
        if (busy.has(sessionID)) return
        await push(row, false, password)
        return
      }

      warnOnce(
        `${sessionID}:changed`,
        "The repository file changed or differs from this conversation. Open /portable to resolve.",
      )
    } catch (error) {
      if (errorText(error).toLowerCase().includes("wrong password")) forget(sessionID)
      warnOnce(`${sessionID}:${errorText(error)}`, errorText(error))
    }
  }

  async function autoUpdateOnView(sessionID: string): Promise<void> {
    if (disposed || !enabled() || !autoUpdate()) return
    if (busy.has(sessionID) || !portableIDs.has(sessionID)) return
    const session = context.data.session.get(sessionID)
    if (!session || session.parentID) return
    const route = context.ui.router.current()
    if (route.type !== "session" || route.sessionID !== sessionID) return

    try {
      const view = await scan()
      const row = view.rows.find((item) => item.entry.sessionID === sessionID)
      if (row?.status !== "pull") return
      if (context.data.session.status(sessionID) === "running") return
      const password = await passwordFor(sessionID)
      if (row.entry.locked && !password) return

      await pull(row, password)
      toast("info", "The conversation was updated from the repository.")
    } catch (error) {
      if (errorText(error).toLowerCase().includes("wrong password")) forget(sessionID)
      warnOnce(`${sessionID}:${errorText(error)}`, errorText(error))
    }
  }

  function scheduleViewPull(sessionID: string): void {
    if (!enabled() || !autoUpdate()) return
    const timer = viewTimers.get(sessionID)
    if (timer) clearTimeout(timer)

    const next = setTimeout(() => {
      viewTimers.delete(sessionID)
      void autoUpdateOnView(sessionID)
    }, 400)
    viewTimers.set(sessionID, next)
  }

  function schedule(sessionID: string): void {
    const timer = timers.get(sessionID)
    if (timer) clearTimeout(timer)

    const next = setTimeout(() => {
      timers.delete(sessionID)
      void autoExport(sessionID)
    }, 1500)
    timers.set(sessionID, next)
  }

  function scheduleStop(sessionID: string): void {
    if (!enabled() || !auto()) return
    schedule(sessionID)
  }

  // Save whenever a turn stops, not only on a clean idle. Errors, quota,
  // retries, and a manual interrupt all emit one of these events; the timer
  // coalesces the burst into one export.
  const offIdle = context.data.on("session.idle", (event) => scheduleStop(event.data.sessionID))
  const offStatus = context.data.on("session.status", (event) => {
    if (event.data.status.type !== "idle") return
    scheduleStop(event.data.sessionID)
  })
  const offSucceeded = context.data.on("session.execution.succeeded", (event) =>
    scheduleStop(event.data.sessionID),
  )
  const offFailed = context.data.on("session.execution.failed", (event) =>
    scheduleStop(event.data.sessionID),
  )
  const offInterrupted = context.data.on("session.execution.interrupted", (event) =>
    scheduleStop(event.data.sessionID),
  )

  // Opening a pinned conversation is the moment a pull from another PC should
  // land. The TUI acknowledges a view when the session becomes the route, and
  // the debounce lets the host finish loading it first.
  const offSelect = context.data.on("tui.session.select", (event) =>
    scheduleViewPull(event.data.sessionID),
  )
  const offViewed = context.data.on("session.viewed", (event) =>
    scheduleViewPull(event.data.sessionID),
  )

  // A generated title arrives as a rename after the first turn. Mark it then,
  // without scanning the workspace on every rename.
  const offRenamed = context.data.on("session.renamed", (event) => {
    if (disposed || !enabled() || !markerOn()) return
    const sessionID = event.data.sessionID
    if (!portableIDs.has(sessionID)) return

    const session = context.data.session.get(sessionID)
    if (!session || session.parentID) return

    const title = markPortableTitle(event.data.title)
    if (!title || title === event.data.title) return
    void context.client.session.update({ sessionID, title }).catch(() => {})
  })

  // Deleting the local conversation by hand also retires its portable origin,
  // so the row stops offering a merge into something that no longer exists.
  const offDeleted = context.data.on("session.deleted", (event) => {
    const deleted = event.data.sessionID
    const stale = Object.entries(origins)
      .filter(([, origin]) => origin === deleted)
      .map(([portableID]) => portableID)
    if (stale.length === 0) return

    void updateOrigins((draft) => {
      for (const portableID of stale) delete draft[portableID]
    })
  })

  // Changing Title marker in /tweaks applies at once, including the sessions
  // already open. Deferring skips the initial run; startup sync handles that.
  const stopMarkerEffect = createRoot((stop) => {
    createEffect(
      on(
        markerOn,
        (marked, previous) => {
          if (previous === undefined) return
          void applyMarkers(marked)
        },
        { defer: true },
      ),
    )
    return stop
  })

  // Turning the setting off forgets every password already cached in memory.
  const stopUnlockEffect = createRoot((stop) => {
    createEffect(
      on(
        keepUnlocked,
        (value, previous) => {
          if (previous === undefined) return
          if (!value) unlocked.clear()
        },
        { defer: true },
      ),
    )
    return stop
  })

  // Turning the vault off removes the passwords it stored. In-memory passwords
  // follow Keep unlocked, which owns their lifetime.
  const stopVaultEffect = createRoot((stop) => {
    createEffect(
      on(
        vaultOn,
        (value, previous) => {
          if (previous === undefined) return
          if (value) {
            vaultAvailable = undefined
            return
          }
          const cached = [...vaultCache.keys()]
          vaultCache.clear()
          for (const sessionID of cached) forgetVault(sessionID)
          void scan()
            .then((view) => {
              if (vaultOn()) return
              for (const row of view.rows) forgetVault(row.entry.sessionID)
            })
            .catch(() => {})
        },
        { defer: true },
      ),
    )
    return stop
  })

  const startupTimer = setTimeout(() => {
    void startupSync().catch((error) => warnOnce("startup", errorText(error)))
  }, 500)

  function dispose(): void {
    disposed = true
    offIdle()
    offStatus()
    offSucceeded()
    offFailed()
    offInterrupted()
    offSelect()
    offViewed()
    offRenamed()
    offDeleted()
    stopMarkerEffect()
    stopUnlockEffect()
    stopVaultEffect()
    unlocked.clear()
    vaultCache.clear()
    clearTimeout(startupTimer)
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    for (const timer of viewTimers.values()) clearTimeout(timer)
    viewTimers.clear()
    for (const entry of waits) {
      clearTimeout(entry.timer)
      entry.resolve()
    }
    waits.clear()
  }

  return {
    scan,
    sync,
    make,
    unmake,
    push,
    pull,
    keepBoth,
    importEntry,
    copyOf,
    hasLocal,
    keepLocal,
    makeLocal,
    password: (row) => passwordFor(row.entry.sessionID),
    isUnlocked,
    remembersPassword,
    unlock,
    rekey,
    forget,
    open,
    dispose,
  }
}

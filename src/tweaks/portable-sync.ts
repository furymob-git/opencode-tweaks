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
  isUnlocked(sessionID: string): boolean
  /** True when an unlocked password stays cached for this OpenCode window. */
  keepsUnlocked(): boolean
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
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const waits = new Set<{
    readonly timer: ReturnType<typeof setTimeout>
    readonly resolve: () => void
  }>()
  const busy = new Set<string>()
  const warned = new Set<string>()
  // A password stays in memory for this TUI only. It never reaches storage.
  const unlocked = new Map<string, string>()
  // Session IDs whose file this TUI has seen. A rename comes from the server,
  // so this set tells the title handler which titles are allowed to carry the
  // marker without scanning the workspace on every rename.
  const portableIDs = new Set<string>()
  let disposed = false

  const setting = (id: string) => store.read(portableTweak, portableSetting(id)).value
  const enabled = () => setting("enabled") === true
  const startup = () => setting("startup") === true
  const auto = () => setting("auto") === true
  const anonymize = () => setting("anonymize") === true
  const sinceSummary = () => setting("sinceSummary") === true
  const keepUnlocked = () => setting("keepUnlocked") === true
  const markerOn = () => setting("marker") === true
  const tabsSetting = () => setting("tabs") === true
  const tabsOn = () => tabsSetting() && context.ui.tabs.enabled()
  // Portable files belong to the workspace the TUI is showing. An RPC without
  // a location reaches the server's default location, which is not the project.
  const workspaceLocation = () => ({ directory: context.data.location.default().directory })

  function toast(variant: "info" | "success" | "warning" | "error", message: string): void {
    context.ui.toast.show({ variant, title: "Portable", message })
  }

  function warnOnce(sessionID: string, message: string): void {
    const key = `${sessionID}:${message}`
    if (warned.has(key)) return
    warned.add(key)
    toast("warning", message)
  }

  function tabsWarning(): string | undefined {
    if (!tabsSetting() || context.ui.tabs.enabled()) return undefined
    return "This conversation is now portable. Session tabs are disabled, so open it from /portable"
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

  function cachedPassword(sessionID: string): string | undefined {
    return keepUnlocked() ? unlocked.get(sessionID) : undefined
  }

  function rememberPassword(sessionID: string, password: string): void {
    if (keepUnlocked()) unlocked.set(sessionID, password)
    else unlocked.delete(sessionID)
  }

  async function unlock(sessionID: string, password: string): Promise<boolean> {
    const result = (await rpcReady(() =>
      context.client
        .rpc(Portable)
        .verify({ sessionID, password }, { location: workspaceLocation() }),
    )) as { ok: boolean }

    if (result.ok) rememberPassword(sessionID, password)
    return result.ok
  }

  function isUnlocked(sessionID: string): boolean {
    return cachedPassword(sessionID) !== undefined
  }

  function keepsUnlocked(): boolean {
    return keepUnlocked()
  }

  function forget(sessionID: string): void {
    unlocked.delete(sessionID)
  }

  async function rekey(
    sessionID: string,
    currentPassword: string | undefined,
    nextPassword: string | undefined,
  ): Promise<void> {
    await rpcReady(() =>
      context.client.rpc(Portable).rekey(
        {
          sessionID,
          currentPassword: currentPassword ?? cachedPassword(sessionID),
          nextPassword,
          anonymize: anonymize(),
        },
        { location: workspaceLocation() },
      ),
    )

    if (nextPassword) rememberPassword(sessionID, nextPassword)
    else unlocked.delete(sessionID)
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

    const rows = entries.map<PortableRow>((entry) => {
      if (entry.status === "invalid") {
        return { entry, directory: result.directory, status: "invalid" }
      }
      const local = context.data.session.get(entry.sessionID)
      return {
        entry,
        directory: result.directory,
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

  async function exportSession(sessionID: string): Promise<PortableTransfer> {
    // Sanitizing replaces titles, text, paths, attachments, and IDs with
    // placeholders, so the file could not be reopened as a conversation.
    // Portable files rely on password encryption and path anonymization.
    const exported = (await context.client.experimental.session.export({
      sessionID,
      sanitize: false,
    })) as unknown as PortableTransfer
    const data = sinceSummary() ? trimToLastSummary(exported) : exported

    // The marker belongs to this PC's display setting, never to the shared
    // file. Two machines can then differ without rewriting each other's titles.
    const title = unmarkPortableTitle(data.info.title)
    if (title === data.info.title) return data
    return { ...data, info: { ...data.info, title } }
  }

  async function importSession(
    data: PortableTransfer,
    directory = workspaceLocation().directory,
  ): Promise<string> {
    // The portable file belongs to the workspace that holds it. Asking the
    // server for its default location can resolve to the process home
    // directory, which would reopen the conversation under `~`.
    const location = await context.client.location.get({ location: { directory } })
    const input = {
      info: {
        ...data.info,
        projectID: location.project.id,
        location: { directory: location.directory },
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
    portableIDs.add(imported.id)
    await applyTitle(imported.id)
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

  async function make(sessionID: string, password?: string): Promise<PortableActionResult> {
    return exclusive(sessionID, async () => {
      const session = context.data.session.get(sessionID)
      if (!session) throw new Error("The conversation is not loaded")
      if (session.parentID) throw new Error("Only root conversations can be portable")

      // Mark before exporting so the session update and the file timestamp
      // describe the same moment; the export strips the marker from the file.
      await applyTitle(sessionID)
      const data = await exportSession(sessionID)
      const written = (await context.client.rpc(Portable).write(
        {
          data,
          createOnly: true,
          anonymize: anonymize(),
          password,
        },
        { location: workspaceLocation() },
      )) as { path: string }
      if (password) rememberPassword(sessionID, password)
      portableIDs.add(sessionID)
      await updateSyncState((draft) => {
        draft[sessionID] = nextState(data.info.time.updated, data.info.time.updated)
      })

      const warning = tabsWarning()
      if (tabsOn()) {
        context.ui.tabs.open(sessionID)
        context.ui.tabs.move(sessionID, 0)
      }
      return { path: written.path, warning }
    })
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

      await updateSyncState((draft) => {
        delete draft[row.entry.sessionID]
      })
      portableIDs.delete(row.entry.sessionID)
      unlocked.delete(row.entry.sessionID)
      await applyTitle(row.entry.sessionID, false)
      return {
        warning: result.removed ? undefined : "There was no portable file to remove",
      }
    })
  }

  async function push(
    row: PortableRow,
    force = false,
    password = cachedPassword(row.entry.sessionID),
  ): Promise<PortableActionResult> {
    return exclusive(row.entry.sessionID, async () => {
      const data = await exportSession(row.entry.sessionID)
      const written = (await context.client.rpc(Portable).write(
        {
          data,
          force,
          expectedUpdatedAt: force ? undefined : row.entry.updatedAt,
          anonymize: anonymize(),
          password,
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

  async function importEntry(
    row: PortableRow,
    password = cachedPassword(row.entry.sessionID),
  ): Promise<PortableActionResult> {
    return exclusive(row.entry.sessionID, async () => {
      if (await existsOnServer(row.entry.sessionID)) {
        await context.data.session.sync(row.entry.sessionID).catch(() => {})
        throw new Error(
          "This conversation already exists on this PC. Run /portable again to see its state",
        )
      }

      const file = (await context.client.rpc(Portable).read(
        {
          sessionID: row.entry.sessionID,
          password,
        },
        { location: workspaceLocation() },
      )) as TransferResponse
      if (file.locked) throw new Error("This portable file is locked. Enter its password first")
      if (!file.data) throw new Error(file.error ?? "The portable file could not be read")

      const imported = await importSession(file.data, row.directory)
      await updateSyncState((draft) => {
        draft[imported] = nextState(row.entry.updatedAt, row.entry.updatedAt)
      })

      if (tabsOn()) {
        context.ui.tabs.open(imported)
        context.ui.tabs.move(imported, 0)
      }
      return { sessionID: imported }
    })
  }

  function assertReplaceable(row: PortableRow): void {
    const id = row.entry.sessionID
    if (context.data.session.status(id) === "running") {
      throw new Error("Wait for the conversation to finish before replacing it")
    }
    const route = context.ui.router.current()
    if (route.type === "session" && route.sessionID === id) {
      throw new Error("Open another conversation before replacing this one")
    }
    if (context.data.session.family(id).length > 1) {
      throw new Error(
        "This conversation has subagent sessions, so it cannot be replaced automatically",
      )
    }
  }

  async function pull(
    row: PortableRow,
    password = cachedPassword(row.entry.sessionID),
  ): Promise<PortableActionResult> {
    const id = row.entry.sessionID
    const session = context.data.session.get(id)
    if (!session) return importEntry(row, password)

    return exclusive(id, async () => {
      assertReplaceable(row)

      const local = await exportSession(id)
      const file = (await context.client.rpc(Portable).read(
        {
          sessionID: id,
          password,
        },
        { location: workspaceLocation() },
      )) as TransferResponse
      if (file.locked) throw new Error("This portable file is locked. Enter its password first")
      if (!file.data) throw new Error(file.error ?? "The portable file could not be read")

      const recovery = (await context.client.rpc(Portable).recovery(
        {
          data: local,
        },
        { location: workspaceLocation() },
      )) as { path: string }

      try {
        await context.client.session.remove({ sessionID: id })
        await importSession(file.data, row.directory)
      } catch (error) {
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
      await updateSyncState((draft) => {
        draft[id] = nextState(row.entry.updatedAt, row.entry.updatedAt)
      })
      if (tabsOn()) {
        context.ui.tabs.open(id)
        context.ui.tabs.move(id, 0)
      }
      return { sessionID: id }
    })
  }

  async function keepBoth(
    row: PortableRow,
    password = cachedPassword(row.entry.sessionID),
  ): Promise<PortableActionResult> {
    const session = context.data.session.get(row.entry.sessionID)
    if (!session) throw new Error("The conversation is not loaded")
    assertReplaceable(row)

    const title = unmarkPortableTitle(session.title)?.trim() || "Untitled conversation"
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

  async function sync(): Promise<PortableSyncResult> {
    const view = await scan()
    const errors: string[] = []
    let imported = 0
    let pushed = 0
    let conflicts = 0

    for (const row of view.rows) {
      const id = row.entry.sessionID

      if (row.status === "invalid") continue
      const password = cachedPassword(id)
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

      // A newer repository file is never pulled over a local session without
      // the explicit choice in the dialog; the tab may hold unsaved input.
      conflicts += 1
    }

    const fresh = await scan()
    await applyTitles(fresh)
    ensureTabs(fresh)
    return { scan: fresh, imported, pushed, conflicts, errors }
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
    for (const row of view.rows) {
      if (disposed) return
      if (row.status !== "import") continue
      const password = cachedPassword(row.entry.sessionID)
      if (row.entry.locked && !password) continue
      // A slow session load can make an existing conversation look missing.
      // Importing it would only conflict, so adopt the server copy instead.
      if (await existsOnServer(row.entry.sessionID)) {
        await context.data.session.sync(row.entry.sessionID).catch(() => {})
        continue
      }
      try {
        await importEntry(row, password)
      } catch (error) {
        warnOnce(row.entry.sessionID, errorText(error))
      }
    }

    if (disposed) return
    const fresh = await scan()
    if (disposed) return
    for (const row of fresh.rows) {
      const id = row.entry.sessionID
      const password = cachedPassword(id)
      if (row.entry.locked && !password) continue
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
          warnOnce(id, errorText(error))
        }
      }
    }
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
      const password = cachedPassword(sessionID)
      if (row.entry.locked && !password) {
        warnOnce(sessionID, "Unlock this portable file so Auto export can save it")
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
        sessionID,
        "The repository file changed or differs from this conversation. Open /portable to resolve.",
      )
    } catch (error) {
      warnOnce(sessionID, errorText(error))
    }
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
    offRenamed()
    stopMarkerEffect()
    stopUnlockEffect()
    unlocked.clear()
    clearTimeout(startupTimer)
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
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
    isUnlocked,
    keepsUnlocked,
    unlock,
    rekey,
    forget,
    open,
    dispose,
  }
}

import type { Context } from "@opencode/plugin/tui/context"
import { completionLinger, estimateRequested } from "../progress/plan"
import {
  emptyProgressStats,
  type ProgressStats,
  type ProjectProgressStats,
  projectStats,
  recordCommand,
  recordEnd,
  recordPlan,
  recordShown,
} from "../progress/stats"
import { Progress } from "../rpc"
import { progressSetting, progressTweak } from "./progress"
import type { SettingsStore } from "./settings"

export interface ProgressController {
  /** Whether `/progress` armed the current turn for this session. */
  armed(sessionID: string): boolean
  /** Toggle the per-turn arm for the session on screen. */
  toggle(): void
  /** Tell the server whether it may ask the model for an estimate. */
  configure(): Promise<void>
  /** Local counters for the workspace this TUI is open in. */
  stats(): ProjectProgressStats
  noteShown(): void
  notePlan(): void
  noteEnd(trackedMs: number, complete: boolean): void
  dispose(): void
}

function workspaceDirectory(context: Context): string {
  if (context.location?.directory) return context.location.directory
  try {
    return context.data.location.default().directory
  } catch {
    return "unknown"
  }
}

/**
 * The TUI half of the progress strip. It owns the per-turn arm state and the
 * local usage counters; the strip itself reads session messages directly, so
 * no server work and no model request is involved.
 */
export function startProgress(context: Context, store: SettingsStore): ProgressController {
  const [armedState, updateArmed] = context.storage.memory<{
    sessions: Record<string, boolean>
  }>("progress-armed", { initial: { sessions: {} } })
  const [stats, updateStats] = context.storage.store<ProgressStats>("progress-stats", {
    initial: emptyProgressStats(),
  })

  const directory = workspaceDirectory(context)
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const setting = (id: string) => store.read(progressTweak, progressSetting(id)).value
  const enabled = () => setting("enabled") === true
  const estimate = () => setting("estimate") === true
  const mode = () => (setting("mode") === "auto" ? "auto" : "command")
  const updateMode = () => (setting("updates") === "tools" ? "tools" : "replies")

  // The estimate instruction is scoped to the sessions the user armed.
  // Subagents and unarmed background sessions must not spend tokens on a strip
  // they do not own.
  const activeSession = (): string | undefined => {
    try {
      const route = context.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    } catch {
      return undefined
    }
  }

  // A portable session lives in a subdirectory and is served by its own plugin
  // instance. The RPC must target that instance, not the TUI workspace, or the
  // gate stays off for the request that needs it.
  function sessionDirectory(sessionID: string | undefined): string {
    const location = sessionID ? context.data.session.get(sessionID)?.location : undefined
    return location?.directory ?? workspaceDirectory(context)
  }

  // Calls are serialized so a slow `false` cannot land after a newer `true`.
  let configuring: Promise<void> = Promise.resolve()
  // Sessions this TUI last told the server to gate. A disarm removes only
  // that session, so another tab's gate is never cleared by mistake.
  const configured = new Set<string>()

  async function send(
    sessionID: string | undefined,
    next: boolean,
    updates: "replies" | "tools",
  ): Promise<void> {
    await context.client
      .rpc(Progress)
      .configure(
        { estimate: next, sessionID, updates },
        { location: { directory: sessionDirectory(sessionID) } },
      )
  }

  function forget(sessionID: string, updates: "replies" | "tools"): void {
    configuring = configuring.then(async () => {
      try {
        await send(sessionID, false, updates)
        configured.delete(sessionID)
      } catch {
        // A plugin reload drops the RPC; the next turn start retries it.
      }
    })
  }

  function configure(): Promise<void> {
    const sessionID = activeSession()
    // Only ask while the strip can use the estimate: an armed command turn or
    // any turn in auto mode. Unarmed turns spend no prompt tokens.
    const wanted = (armed: boolean) =>
      estimateRequested({
        enabled: enabled(),
        estimate: estimate(),
        mode: mode(),
        armed,
      })
    const updates = updateMode()
    const desired = new Map<string, boolean>()

    // Every armed session keeps its gate, even when another tab is on screen.
    for (const [id, armed] of Object.entries(armedState.sessions)) {
      if (armed) desired.set(id, wanted(true))
    }
    if (sessionID !== undefined)
      desired.set(sessionID, wanted(armedState.sessions[sessionID] === true))

    // A session that lost its arm while another tab is on screen is still in
    // the server gate; ask for its removal explicitly.
    for (const id of configured) if (!desired.has(id)) desired.set(id, false)

    configuring = configuring.then(async () => {
      if (desired.size === 0) {
        try {
          await send(undefined, false, updates)
        } catch {
          // A plugin reload drops the RPC; the next turn start retries it.
        }
        return
      }

      for (const [id, next] of desired) {
        try {
          await send(id, next, updates)
          if (next) configured.add(id)
          else configured.delete(id)
        } catch {
          // A plugin reload drops the RPC; the next turn start retries it.
        }
      }
    })
    return configuring
  }

  function record(mutate: (draft: ProgressStats) => void): void {
    void updateStats((draft) => mutate(draft)).catch(() => {})
  }

  function cancelDisarm(sessionID: string): void {
    const timer = timers.get(sessionID)
    if (!timer) return
    clearTimeout(timer)
    timers.delete(sessionID)
  }

  function disarm(sessionID: string): void {
    cancelDisarm(sessionID)
    const wasArmed = armedState.sessions[sessionID] === true
    if (wasArmed) {
      updateArmed((draft) => {
        delete draft.sessions[sessionID]
      })
    }
    if (wasArmed || configured.has(sessionID)) forget(sessionID, updateMode())
  }

  // The strip holds after the turn on its own. The arm follows the hold so the
  // next turn starts unarmed unless /progress arms it again. A "never" hold
  // drops the arm immediately while the strip stays visible.
  function scheduleDisarm(sessionID: string): void {
    if (!armedState.sessions[sessionID] || timers.has(sessionID)) return
    const hold = completionLinger(setting("linger"))
    const timer = setTimeout(
      () => {
        timers.delete(sessionID)
        disarm(sessionID)
      },
      hold === "never" ? 0 : hold,
    )
    timers.set(sessionID, timer)
  }

  function toggle(): void {
    const route = context.ui.router.current()
    if (route.type !== "session") {
      context.ui.toast.show({
        variant: "info",
        title: "Progress",
        message: "Open a session first.",
      })
      return
    }
    if (!enabled()) return

    const sessionID = route.sessionID
    if (armedState.sessions[sessionID]) {
      disarm(sessionID)
      void configure()
      context.ui.toast.show({
        variant: "info",
        title: "Progress",
        message: "Progress off for this turn.",
      })
      return
    }

    updateArmed((draft) => {
      draft.sessions[sessionID] = true
    })
    void configure()
    record((draft) => recordCommand(draft, directory, Date.now()))

    const running = context.data.session.status(sessionID) === "running"
    context.ui.toast.show({
      variant: "info",
      title: "Progress",
      message: running ? "Progress on for this turn." : "Progress armed for the next turn.",
    })
  }

  // A turn that starts while the previous turn's linger is still pending is a
  // new turn, so it must not inherit the old arm. An arm made while idle has
  // no pending timer and survives into the turn it was made for.
  const offStarted = context.data.on("session.execution.started", (event) => {
    if (timers.has(event.data.sessionID)) disarm(event.data.sessionID)
    void configure()
  })
  const offSucceeded = context.data.on("session.execution.succeeded", (event) => {
    scheduleDisarm(event.data.sessionID)
  })
  const offFailed = context.data.on("session.execution.failed", (event) => {
    scheduleDisarm(event.data.sessionID)
  })
  const offInterrupted = context.data.on("session.execution.interrupted", (event) => {
    scheduleDisarm(event.data.sessionID)
  })
  const offIdle = context.data.on("session.idle", (event) => {
    scheduleDisarm(event.data.sessionID)
  })
  const offDeleted = context.data.on("session.deleted", (event) => {
    disarm(event.data.sessionID)
  })

  void configure()

  return {
    armed: (sessionID) => armedState.sessions[sessionID] === true,
    toggle,
    configure,
    stats: () => projectStats(stats, directory),
    noteShown: () => record((draft) => recordShown(draft, directory, Date.now())),
    notePlan: () => record((draft) => recordPlan(draft, directory, Date.now())),
    noteEnd: (trackedMs, complete) =>
      record((draft) => recordEnd(draft, directory, trackedMs, complete, Date.now())),
    dispose: () => {
      offStarted()
      offSucceeded()
      offFailed()
      offInterrupted()
      offIdle()
      offDeleted()
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}

import type { Context } from "@opencode/plugin/tui/context"
import { Auto } from "../rpc"
import { startOfDay } from "../spend/report"
import { autoSetting, autoTweak } from "./auto"
import type { SettingsStore } from "./settings"
import { listValues } from "./types"

export interface AutoController {
  /** Sends the current settings to the server instance that owns Auto. */
  configure(): Promise<void>
  dispose(): void
}

/**
 * The TUI half of Auto. The server registers the agents; this keeps it told
 * which profile and history policy the user chose. Calls are serialized so a
 * slow request cannot overwrite a newer setting.
 */
export function startAuto(context: Context, store: SettingsStore): AutoController {
  const setting = (id: string) => store.read(autoTweak, autoSetting(id)).value
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function workspaceDirectory(): string | undefined {
    if (context.location?.directory) return context.location.directory
    try {
      return context.data.location.default().directory
    } catch {
      return undefined
    }
  }

  const activeSession = (): string | undefined => {
    try {
      const route = context.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    } catch {
      return undefined
    }
  }

  function directory(sessionID: string | undefined): string | undefined {
    return (
      (sessionID ? context.data.session.get(sessionID)?.location?.directory : undefined) ??
      workspaceDirectory()
    )
  }

  let pending: Promise<void> = Promise.resolve()

  /**
   * Today's spend from the messages the TUI already holds. A session with no
   * loaded messages falls back to its reported total, which errs high: an
   * overestimate pauses Auto, an underestimate would burn the quota.
   */
  function spentToday(): number {
    const now = Date.now()
    const from = startOfDay(now)
    let total = 0

    for (const session of context.data.session.list()) {
      if (session.time.updated < from) continue

      const messages = context.data.session.message.list(session.id)
      if (messages.length === 0) {
        total += Number(session.cost ?? 0)
        continue
      }
      for (const message of messages) {
        if ((message.time?.created ?? 0) < from) continue
        // Only assistant messages carry a cost.
        if ("cost" in message) total += Number(message.cost ?? 0)
      }
    }

    return total
  }

  /** Only boolean entries reach the server's pool and provider maps. */
  function toggles(id: string): Record<string, boolean> {
    const values = listValues(store.read(autoTweak, autoSetting(id)).value)
    return Object.fromEntries(
      Object.entries(values).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    )
  }

  function configure(): Promise<void> {
    const location = directory(activeSession())
    const input = {
      enabled: setting("enabled") === true,
      profile: String(setting("profile")),
      conductorModel: String(setting("conductorModel")),
      planFirst: String(setting("planFirst")),
      maxParallel: String(setting("maxParallel")),
      bestOfN: String(setting("bestOfN")),
      repairs: Number(setting("repairs")),
      subagentHistory: String(setting("subagentHistory")),
      worktrees: String(setting("worktrees")),
      pruning: setting("pruning") === "auto",
      toolOutputTokens: Number(setting("toolOutputTokens")),
      trace: setting("trace") !== "off",
      traceDays: Number(setting("traceDays")),
      spentToday: spentToday(),
      modelPool: toggles("modelPool"),
      providers: toggles("providers"),
    }

    pending = pending.then(async () => {
      try {
        await context.client
          .rpc(Auto)
          .configure(input, location ? { location: { directory: location } } : undefined)
        // The composer reads its agent list from the data store: without this,
        // Auto only shows up in Shift+Tab after the next message.
        context.data.location.agent.invalidate(location ? { directory: location } : undefined)
      } catch {
        // A plugin reload drops the RPC; the next turn start retries it.
      }
    })
    return pending
  }

  // The server instance that matters is the one serving the session, and it is
  // only known once a turn starts.
  const offStarted = context.data.on("session.execution.started", (event) => {
    if (timers.has(event.data.sessionID)) return
    timers.set(
      event.data.sessionID,
      setTimeout(() => {
        timers.delete(event.data.sessionID)
        void configure()
      }, 0),
    )
  })

  void configure()

  return {
    configure,
    dispose() {
      offStarted()
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}

import type { Context, SlotMap } from "@opencode/plugin/tui/context"
import { TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { autoSetting, autoTweak } from "./auto"
import { composerAgent } from "./model-note"
import type { SettingsStore } from "./settings"
import { openTeamRanking } from "./team-ranking-dialog"
import {
  isAutoActive,
  peekLines,
  readTeam,
  roleOf,
  shortModel,
  teamFamily,
  teamRoster,
  teamRows,
  teamSummary,
} from "./team-state"

/** The name the detail panel registers under in the session panel slot. */
export const TEAM_PANEL = "opencode-tweaks.auto-team"

/** Shared selection between the sidebar list and the detail panel. */
export interface TeamView {
  readonly selected: () => string | undefined
  select(id: string | undefined): void
  open(id: string): void
  close(): void
}

export function createTeamView(context: Context): TeamView {
  const [selected, setSelected] = createSignal<string | undefined>()

  return {
    selected,
    select: setSelected,
    open(id) {
      setSelected(id)
      context.ui.panel.open(TEAM_PANEL)
    },
    close: () => context.ui.panel.close(),
  }
}

function family(context: Context, rootID: string) {
  return teamFamily(readTeam(context.data.session.list()), rootID, (id) =>
    context.data.session.status(id),
  )
}

/**
 * The sidebar module: the running subagents of the session on screen, with
 * their role, model and state. It renders nothing outside an Auto turn.
 */
export function TeamPanel(props: {
  readonly context: Context
  readonly store: SettingsStore
  readonly input: SlotMap["sidebar.content"]
  readonly view: TeamView
}) {
  const theme = () => props.context.theme
  const enabled = () => props.store.read(autoTweak, autoSetting("showTeam")).value === true
  const [collapsed, setCollapsed] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())

  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  const nodes = createMemo(() => family(props.context, props.input.sessionID))
  const rows = createMemo(() => teamRows(nodes()))
  const header = createMemo(() => teamSummary(nodes(), now()))
  const agents = createMemo(() => props.context.data.location.agent.list() ?? [])
  const roster = createMemo(() => teamRoster(agents()))
  // The panel shows before the first message: the composer's live selection
  // already says whether the user sits on Auto.
  const autoActive = createMemo(() => {
    // The composer's agent label only lives in the render tree: re-read it on
    // the tick so a Shift+Tab is followed without waiting for a message.
    now()
    const session = props.context.data.session.get(props.input.sessionID)
    const live = props.context.ui.model.current()
    const current = composerAgent(props.context.renderer.root, agents())
    return isAutoActive({
      ...(current
        ? { sessionAgent: current }
        : session?.agent
          ? { sessionAgent: session.agent }
          : {}),
      ...(live ? { live } : {}),
      agents: agents(),
    })
  })

  const inspect = (id: string) => {
    void openTeamRanking(props.context, id).catch((error) => {
      props.context.ui.toast.show({
        variant: "error",
        title: "Auto",
        message: error instanceof Error ? error.message : String(error),
      })
    })
  }

  return (
    <Show when={enabled() && (autoActive() || rows().length > 0)}>
      <box flexDirection="column">
        <box flexDirection="row" onMouseUp={() => setCollapsed((value) => !value)}>
          <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
            {collapsed() ? "▶" : "▼"} Agents
          </text>
          <Show when={rows().length > 0}>
            <text fg={theme().text.muted}>
              {` · ${header().running} running · ${header().idle} done · ${header().elapsed}`}
            </text>
          </Show>
        </box>
        <Show when={!collapsed()}>
          <Show
            when={rows().length > 0}
            fallback={
              <box flexDirection="column">
                <For each={roster()}>
                  {(role) => (
                    <box flexDirection="row" gap={1} onMouseUp={() => inspect(role.id)}>
                      <text fg={theme().text.muted}>○</text>
                      <text fg={theme().text.base}>{role.role}</text>
                      <text fg={theme().text.muted}>{shortModel(role.model)}</text>
                    </box>
                  )}
                </For>
                <Show when={roster().length === 0}>
                  <text fg={theme().text.muted}>No roles registered.</text>
                </Show>
              </box>
            }
          >
            <For each={rows().slice(0, 8)}>
              {(row) => (
                <box
                  flexDirection="row"
                  gap={1}
                  onMouseUp={() => props.view.open(row.id)}
                  onMouseDown={() => props.view.select(row.id)}
                >
                  <text
                    fg={
                      row.status === "running"
                        ? theme().text.feedback.info.base
                        : theme().text.muted
                    }
                  >
                    {row.status === "running" ? "●" : "○"}
                  </text>
                  <text fg={theme().text.base}>
                    {`${"  ".repeat(Math.max(0, row.depth - 1))}${roleOf(row.agent)}`}
                  </text>
                  <text fg={theme().text.muted}>{shortModel(row.model)}</text>
                </box>
              )}
            </For>
            <Show when={rows().length > 8}>
              <text fg={theme().text.muted}>{`… ${rows().length - 8} more`}</text>
            </Show>
          </Show>
        </Show>
      </box>
    </Show>
  )
}

/**
 * The detail panel: one subagent's metadata and the last lines of its
 * conversation, read-only. `o` or the footer opens the native conversation.
 */
export function TeamDetail(props: {
  readonly context: Context
  readonly input: SlotMap["session.panel"]
  readonly view: TeamView
}) {
  const theme = () => props.context.theme

  const session = createMemo(() => {
    const id = props.view.selected()
    return id ? props.context.data.session.get(id) : undefined
  })

  createEffect(() => {
    const id = session()?.id
    if (id) void props.context.data.session.message.sync(id)
  })

  const messages = createMemo(() => {
    const id = session()?.id
    return id ? props.context.data.session.message.list(id) : []
  })
  const lines = createMemo(() => peekLines(messages(), 14))

  const openConversation = () => {
    const id = session()?.id
    if (id) props.context.ui.router.navigate({ type: "session", sessionID: id })
  }

  const stop = () => {
    const id = session()?.id
    if (id) void props.context.client.session.interrupt({ sessionID: id })
  }

  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "opencode-tweaks.auto-team.open-conversation",
        title: "Open the subagent conversation",
        bind: "o",
        run: openConversation,
      },
    ],
  }))

  return (
    <box flexDirection="column" gap={1} padding={1}>
      <Show when={session()} fallback={<text fg={theme().text.muted}>Select a subagent.</text>}>
        {(info: () => NonNullable<ReturnType<typeof session>>) => (
          <>
            <box flexDirection="row" gap={1}>
              <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
                {roleOf(info().agent)}
              </text>
              <text fg={theme().text.muted}>
                {props.context.data.session.status(info().id) === "running" ? "running" : "idle"}
              </text>
            </box>
            <text fg={theme().text.base}>{info().title ?? info().id}</text>
            <text fg={theme().text.muted}>{`${shortModel(info().model, 40)} · ${info().id}`}</text>
            <text fg={theme().text.muted}>
              {`in ${info().tokens.input} · out ${info().tokens.output} · cache ${info().tokens.cache.read} · $${info().cost.toFixed(4)}`}
            </text>
            <box flexDirection="column">
              <For each={lines()}>
                {(line) => (
                  <text fg={line.kind === "tool" ? theme().text.muted : theme().text.base}>
                    {`${line.kind === "user" ? "> " : line.kind === "tool" ? "▸ " : "  "}${line.label}${line.status ? ` (${line.status})` : ""}`}
                  </text>
                )}
              </For>
              <Show when={lines().length === 0}>
                <text fg={theme().text.muted}>No messages yet.</text>
              </Show>
            </box>
            <box flexDirection="row" gap={2}>
              <text fg={theme().text.muted} onMouseUp={openConversation}>
                o conversation
              </text>
              <text fg={theme().text.muted} onMouseUp={stop}>
                x stop
              </text>
              <text fg={theme().text.muted} onMouseUp={() => props.input.close()}>
                esc close
              </text>
            </box>
          </>
        )}
      </Show>
    </box>
  )
}

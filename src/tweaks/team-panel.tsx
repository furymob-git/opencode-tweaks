import type { Context, SlotMap } from "@opencode/plugin/tui/context"
import { TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { autoSetting, autoTweak } from "./auto"
import { composerAgent } from "./model-note"
import type { SettingsStore } from "./settings"
import { openTeamRanking } from "./team-ranking-page"
import {
  compactModelName,
  displayNames,
  isAutoActive,
  peekLines,
  readTeam,
  roleOf,
  rowLabels,
  shortModel,
  spinnerFrame,
  teamFamily,
  teamGroups,
  teamRoster,
  teamRows,
  teamSummary,
  titleRole,
  variantOf,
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

  const nodes = createMemo(() => family(props.context, props.input.sessionID))
  const rows = createMemo(() => teamRows(nodes()))
  const header = createMemo(() => teamSummary(nodes(), now()))
  const agents = createMemo(() => props.context.data.location.agent.list() ?? [])
  const roster = createMemo(() => teamRoster(agents()))
  const modelNames = createMemo(
    () =>
      new Map(
        (props.context.data.location.model.list() ?? []).map((entry) => [
          `${entry.providerID}/${entry.id}`,
          entry.name,
        ]),
      ),
  )
  // Names of the models actually on screen, cleaned unless two would collide.
  const shownNames = createMemo(() =>
    displayNames(
      [
        ...roster().flatMap((role) => (role.model ? [role.model] : [])),
        ...rows().flatMap((row) => (row.model ? [row.model] : [])),
      ],
      modelNames(),
    ),
  )
  const groups = createMemo(() => teamGroups(rows()))
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [spin, setSpin] = createSignal(0)
  const anyRunning = createMemo(() => rows().some((row) => row.status === "running"))

  // Both clocks tick only while something runs: an idle team must not look
  // like it is still working.
  createEffect(() => {
    if (!anyRunning()) return
    const timer = setInterval(() => setSpin((value) => value + 1), 140)
    onCleanup(() => clearInterval(timer))
  })
  createEffect(() => {
    if (!anyRunning()) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })

  const isOpen = (id: string) => expanded().has(id)
  const toggleGroup = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const marker = (running: boolean) => (running ? spinnerFrame(spin()) : "○")

  /** The catalog's display name for a model, falling back to its ID. */
  const modelName = (model: { providerID: string; id: string } | undefined) =>
    model
      ? (shownNames().get(`${model.providerID}/${model.id}`) ??
        modelNames().get(`${model.providerID}/${model.id}`) ??
        model.id)
      : undefined

  /** One narrow column: compact name, then the variant when it is meaningful. */
  const modelText = (
    model: { providerID: string; id: string; variant?: string } | undefined,
    max = 13,
  ): string => {
    const name = modelName(model)
    if (!name) return "-"
    const variant = variantOf(model)
    return `${compactModelName(name, max)}${variant ? ` · ${variant}` : ""}`
  }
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

  const inspect = (id: string) => openTeamRanking(props.context, id, props.input.sessionID)

  return (
    <Show when={enabled() && (autoActive() || rows().length > 0)}>
      <box flexDirection="column">
        <box flexDirection="row" gap={1} onMouseUp={() => setCollapsed((value) => !value)}>
          <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
            {collapsed() ? "▶" : "▼"} Agents
          </text>
          <Show when={anyRunning()}>
            <text fg={theme().text.muted} wrapMode="none">
              {`· ${header().elapsed}`}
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
                      <text fg={theme().text.base}>{titleRole(role.role)}</text>
                      <text fg={theme().text.muted}>{modelText(role.model, 16)}</text>
                    </box>
                  )}
                </For>
                <Show when={roster().length === 0}>
                  <text fg={theme().text.muted}>No roles registered.</text>
                </Show>
              </box>
            }
          >
            <For each={groups()}>
              {(group) => {
                const shownRows = group.rows.slice(0, 8)
                const labels = rowLabels(shownRows, group.model ? 26 : 11)
                return (
                  <box flexDirection="column">
                    <box
                      flexDirection="row"
                      gap={1}
                      justifyContent="space-between"
                      onMouseUp={() => toggleGroup(group.id)}
                    >
                      <box flexDirection="row" gap={1}>
                        <text
                          fg={
                            group.running > 0 ? theme().text.feedback.info.base : theme().text.muted
                          }
                        >
                          {marker(group.running > 0)}
                        </text>
                        <text fg={theme().text.base}>{titleRole(group.role)}</text>
                        <Show when={group.rows.length > 1}>
                          <text fg={theme().text.muted}>{`×${group.rows.length}`}</text>
                        </Show>
                      </box>
                      <box flexDirection="row" gap={1}>
                        <text fg={theme().text.muted} wrapMode="none">
                          {group.model
                            ? compactModelName(modelName(group.model) ?? "-", 16)
                            : "mixed"}
                        </text>
                        <text fg={theme().text.muted}>{isOpen(group.id) ? "▾" : "▸"}</text>
                      </box>
                    </box>
                    <Show when={isOpen(group.id)}>
                      <For each={shownRows}>
                        {(row, index) => (
                          <box
                            paddingLeft={2}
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
                              {marker(row.status === "running")}
                            </text>
                            <Show when={!group.model}>
                              <box width={13} flexShrink={0}>
                                <text fg={theme().text.base} wrapMode="none">
                                  {compactModelName(modelName(row.model) ?? "-", 13)}
                                </text>
                              </box>
                              <Show when={variantOf(row.model)}>
                                <text fg={theme().text.muted}>{variantOf(row.model)}</text>
                              </Show>
                            </Show>
                            <box flexGrow={1} flexDirection="row" gap={1}>
                              <text fg={theme().text.muted} wrapMode="none">
                                {labels[index()]?.text ?? `#${index() + 1}`}
                              </text>
                              <Show when={labels[index()]?.copy}>
                                {(copy: () => number) => (
                                  <text fg={theme().text.muted}>{`#${copy()}`}</text>
                                )}
                              </Show>
                            </box>
                          </box>
                        )}
                      </For>
                      <Show when={group.rows.length > 8}>
                        <box paddingLeft={2}>
                          <text fg={theme().text.muted}>{`… ${group.rows.length - 8} more`}</text>
                        </box>
                      </Show>
                    </Show>
                  </box>
                )
              }}
            </For>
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

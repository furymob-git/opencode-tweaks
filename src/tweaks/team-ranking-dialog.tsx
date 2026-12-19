import type { Context } from "@opencode/plugin/tui/context"
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, For, Show } from "solid-js"
import { Auto } from "../rpc"
import {
  bar,
  clampPage,
  FACTOR_TITLES,
  formatContext,
  pageCount,
  pageSlice,
  partScale,
  RANKING_FACTORS,
  RANKING_PAGE,
  type RankingEntry,
  type RankingReport,
  signed,
} from "./team-ranking"

function workspaceDirectory(context: Context): string | undefined {
  if (context.location?.directory) return context.location.directory
  try {
    return context.data.location.default().directory
  } catch {
    return undefined
  }
}

/**
 * Asks the server how every model scores for one role and shows the
 * breakdown. The server owns the catalog, the profile and the routing
 * weights, so the view never recomputes a score on its own.
 */
export async function openTeamRanking(context: Context, role: string): Promise<void> {
  const directory = workspaceDirectory(context)
  const report = (await context.client
    .rpc(Auto)
    .ranking({ role }, directory ? { location: { directory } } : undefined)) as RankingReport

  context.ui.dialog.show(() => (
    <RankingDialog context={context} report={report} close={() => context.ui.dialog.clear()} />
  ))
}

function RankingDialog(props: {
  readonly context: Context
  readonly report: RankingReport
  readonly close: () => void
}) {
  const theme = () => props.context.theme
  const dimensions = useTerminalDimensions()
  const width = () => Math.max(40, Math.min(140, dimensions().width - 8))
  const height = () => Math.max(10, Math.min(34, dimensions().height - 8))
  const [page, setPage] = createSignal(0)

  const pages = createMemo(() => pageCount(props.report.entries.length))
  const entries = createMemo(() => pageSlice(props.report.entries, page()))
  const scale = createMemo(() => partScale(props.report.entries.map((entry) => entry.parts)))
  const move = (direction: 1 | -1) =>
    setPage((current) => clampPage(current + direction, props.report.entries.length))

  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "opencode-tweaks.auto-ranking.previous",
        title: "Previous ranking page",
        bind: "left",
        run: () => {
          move(-1)
        },
      },
      {
        id: "opencode-tweaks.auto-ranking.next",
        title: "Next ranking page",
        bind: "right",
        run: () => {
          move(1)
        },
      },
    ],
  }))

  return (
    <box flexDirection="column" gap={1} width={width()}>
      <box flexDirection="row" gap={1}>
        <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
          {props.report.title || "Team"}
        </text>
        <text fg={theme().text.muted}>
          {`· model ranking · ${props.report.entries.length} candidates`}
        </text>
      </box>
      <text fg={theme().text.muted}>
        {`page ${page() + 1}/${pages()} · ${RANKING_PAGE} per page · left/right pages`}
      </text>
      <scrollbox height={height()} width={width()}>
        <For each={entries()}>
          {(entry, index) => (
            <EntryView
              entry={entry}
              rank={page() * RANKING_PAGE + index() + 1}
              scale={scale()}
              theme={theme()}
            />
          )}
        </For>
        <Show when={props.report.entries.length === 0}>
          <text fg={theme().text.muted}>No model fits this role right now.</text>
        </Show>
      </scrollbox>
      <box flexDirection="row" gap={2}>
        <text fg={theme().text.muted} onMouseUp={() => move(-1)}>
          ‹ prev
        </text>
        <text fg={theme().text.muted} onMouseUp={() => move(1)}>
          next ›
        </text>
        <text fg={theme().text.muted} onMouseUp={props.close}>
          esc close
        </text>
      </box>
    </box>
  )
}

function EntryView(props: {
  readonly entry: RankingEntry
  readonly rank: number
  readonly scale: number
  readonly theme: Context["theme"]
}) {
  const facts = () => {
    const entry = props.entry
    const price = entry.free
      ? "free"
      : entry.price > 0
        ? `$${entry.price.toFixed(2)}/M`
        : "no price"
    return [
      `ctx ${formatContext(entry.context)}`,
      price,
      entry.reasoning ? "reasoning" : "",
      entry.variants > 0 ? `${entry.variants} variants` : "",
      entry.speed > 0 ? `${entry.speed} tok/s` : "",
    ]
      .filter((part) => part !== "")
      .join(" · ")
  }

  const factors = () =>
    RANKING_FACTORS.filter((factor) => Math.abs(props.entry.parts[factor] ?? 0) > 0.0005)

  return (
    <box flexDirection="column" marginBottom={1}>
      <box flexDirection="row" gap={1}>
        <text fg={props.theme.text.muted}>{`#${props.rank}`}</text>
        <text fg={props.theme.text.base}>{props.entry.name}</text>
        <text fg={props.theme.text.muted}>{props.entry.provider}</text>
        <text fg={props.theme.text.base}>{props.entry.total.toFixed(2)}</text>
      </box>
      <text fg={props.theme.text.muted}>{facts()}</text>
      <For each={factors()}>
        {(factor) => {
          const value = () => props.entry.parts[factor] ?? 0
          return (
            <box flexDirection="row" gap={1}>
              <text fg={props.theme.text.muted}>
                {(FACTOR_TITLES[factor] ?? factor).padEnd(10)}
              </text>
              <text
                fg={
                  value() < 0
                    ? props.theme.text.feedback.warning.base
                    : props.theme.text.feedback.info.base
                }
              >
                {bar(value(), props.scale)}
              </text>
              <text fg={props.theme.text.base}>{signed(value())}</text>
            </box>
          )
        }}
      </For>
    </box>
  )
}

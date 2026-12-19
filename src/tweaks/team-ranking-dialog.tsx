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
  pageEntries,
  partScale,
  RANKING_FACTORS,
  type RankingEntry,
  type RankingReport,
  signed,
} from "./team-ranking"

const LABEL_WIDTH = 11
const BAR_WIDTH = 20
const VALUE_WIDTH = 7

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
  const height = () => Math.max(10, Math.min(30, dimensions().height - 10))
  const pages = createMemo(() => pageCount(props.report.entries.length))
  const [page, setPage] = createSignal(pages() - 1)

  const shown = createMemo(() => pageEntries(props.report.entries, page()))
  const partMax = createMemo(() => partScale(props.report.entries.map((entry) => entry.parts)))
  const totalMax = createMemo(() =>
    Math.max(1, ...props.report.entries.map((entry) => Math.abs(entry.total))),
  )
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
    <box flexDirection="column" gap={1} width={width()} paddingLeft={2} paddingRight={2}>
      <box flexDirection="column">
        <box flexDirection="row" justifyContent="space-between" gap={2}>
          <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
            Model ranking
          </text>
          <text fg={theme().text.muted} onMouseUp={props.close}>
            esc
          </text>
        </box>
        <text fg={theme().text.muted}>
          {`${props.report.title || "Team"} · ${props.report.profile} profile · context target ${formatContext(props.report.contextTarget)} · ${props.report.entries.length} candidates`}
        </text>
      </box>

      <scrollbox height={height()} width={width() - 4}>
        <For each={shown()}>
          {(row) => (
            <EntryView row={row} partMax={partMax()} totalMax={totalMax()} theme={theme()} />
          )}
        </For>
        <Show when={props.report.entries.length === 0}>
          <text fg={theme().text.muted}>No model fits this role right now.</text>
        </Show>
      </scrollbox>

      <box flexDirection="row" justifyContent="space-between" gap={2}>
        <box flexDirection="row" gap={2}>
          <text fg={page() > 0 ? theme().text.base : theme().text.muted} onMouseUp={() => move(-1)}>
            ‹ prev
          </text>
          <text
            fg={page() < pages() - 1 ? theme().text.base : theme().text.muted}
            onMouseUp={() => move(1)}
          >
            next ›
          </text>
        </box>
        <text fg={theme().text.muted}>{`page ${page() + 1}/${pages()} · left/right`}</text>
      </box>
    </box>
  )
}

function EntryView(props: {
  readonly row: { readonly entry: RankingEntry; readonly rank: number }
  readonly partMax: number
  readonly totalMax: number
  readonly theme: Context["theme"]
}) {
  const entry = () => props.row.entry

  const facts = () => {
    const value = entry()
    const price = value.free
      ? "free"
      : value.price > 0
        ? `$${value.price.toFixed(2)}/M`
        : "no price"
    const variant = value.variant
      ? `variant ${value.variant} (wants ${value.effort}/5)`
      : value.variants > 0
        ? `${value.variants} variants`
        : ""
    return [
      `ctx ${formatContext(value.context)}`,
      price,
      value.reasoning ? "reasoning" : "",
      variant,
      value.speed > 0 ? `${value.speed} tok/s` : "",
    ]
      .filter((part) => part !== "")
      .join(" · ")
  }

  const factors = () =>
    RANKING_FACTORS.filter((factor) => Math.abs(entry().parts[factor] ?? 0) > 0.0005)

  return (
    <box flexDirection="column" marginBottom={1}>
      <box flexDirection="row" gap={1}>
        <text fg={props.theme.text.muted}>{`#${props.row.rank}`}</text>
        <text attributes={TextAttributes.BOLD} fg={props.theme.text.base}>
          {entry().name}
        </text>
        <Show when={entry().chosen}>
          <text fg={props.theme.text.feedback.success.base}>● chosen</text>
        </Show>
        <text fg={props.theme.text.muted}>{entry().provider}</text>
      </box>
      <text fg={props.theme.text.muted}>{facts()}</text>

      <box flexDirection="row" gap={1}>
        <box width={LABEL_WIDTH} flexShrink={0}>
          <text fg={props.theme.text.muted}>total</text>
        </box>
        <text fg={props.theme.hue.accent[200]}>
          {bar(entry().total, props.totalMax, BAR_WIDTH)}
        </text>
        <box width={VALUE_WIDTH} flexShrink={0} justifyContent="flex-end">
          <text attributes={TextAttributes.BOLD} fg={props.theme.hue.accent[200]}>
            {entry().total.toFixed(2)}
          </text>
        </box>
      </box>

      <For each={factors()}>
        {(factor) => {
          const value = () => entry().parts[factor] ?? 0
          const missing = () => factor === "speed" && entry().speed === 0
          return (
            <box flexDirection="row" gap={1}>
              <box width={LABEL_WIDTH} flexShrink={0}>
                <text fg={props.theme.text.muted}>{FACTOR_TITLES[factor] ?? factor}</text>
              </box>
              <text
                fg={
                  missing()
                    ? props.theme.text.muted
                    : value() < 0
                      ? props.theme.text.feedback.warning.base
                      : props.theme.text.feedback.info.base
                }
              >
                {bar(value(), props.partMax, BAR_WIDTH)}
              </text>
              <box width={VALUE_WIDTH} flexShrink={0} justifyContent="flex-end">
                <text fg={missing() ? props.theme.text.muted : props.theme.text.base}>
                  {missing() ? "n/a" : signed(value())}
                </text>
              </box>
            </box>
          )
        }}
      </For>
    </box>
  )
}

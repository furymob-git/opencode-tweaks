import type { Context } from "@opencode/plugin/tui/context"
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { Auto } from "../rpc"
import {
  bar,
  bigDigits,
  chunk,
  clampPage,
  FACTOR_TITLES,
  formatContext,
  pageCount,
  pageEntries,
  partScale,
  RANKING_FACTORS,
  type RankedEntry,
  type RankingEntry,
  type RankingReport,
  signed,
} from "./team-ranking"

const LABEL_WIDTH = 11

function workspaceDirectory(context: Context): string | undefined {
  if (context.location?.directory) return context.location.directory
  try {
    return context.data.location.default().directory
  } catch {
    return undefined
  }
}

function directoryFor(context: Context, sessionID: string | undefined): string | undefined {
  return (
    (sessionID ? context.data.session.get(sessionID)?.location?.directory : undefined) ??
    workspaceDirectory(context)
  )
}

async function loadReport(
  context: Context,
  role: string,
  sessionID: string | undefined,
): Promise<RankingReport> {
  const directory = directoryFor(context, sessionID)
  return (await context.client
    .rpc(Auto)
    .ranking({ role }, directory ? { location: { directory } } : undefined)) as RankingReport
}

/** Opens the full-screen ranking of one team role, replacing the current view. */
export function openTeamRanking(context: Context, role: string, sessionID?: string): void {
  context.ui.router.navigate({
    type: "plugin",
    name: "auto-ranking",
    data: { role, ...(sessionID ? { sessionID } : {}) },
  })
}

/**
 * The ranking poster, in the spirit of `/stats`: a big block number for the
 * best score, a metric row, then each candidate's weighted factors as solid
 * bars, its variant ladder and the reason the router would pick it.
 */
export function TeamRankingPage(props: {
  readonly context: Context
  readonly role: string
  readonly sessionID?: string
  readonly close: () => void
}) {
  const theme = () => props.context.theme
  const dimensions = useTerminalDimensions()
  const width = () => Math.max(40, Math.min(110, dimensions().width - 8))
  const compact = () => dimensions().height < 38
  const columns = () => (width() < 76 ? 1 : 2)
  const barWidth = () => (columns() === 2 ? 10 : 18)

  const [result] = createResource(
    () => props.role,
    (role) => loadReport(props.context, role, props.sessionID),
  )
  const entries = () => result()?.entries ?? []
  const pages = createMemo(() => pageCount(entries().length))
  const [rawPage, setRawPage] = createSignal<number | undefined>()
  // The poster opens on the strongest page: pages run from the weakest up.
  const page = () => clampPage(rawPage() ?? pages() - 1, entries().length)
  const shown = createMemo(() => pageEntries(entries(), page()))
  const partMax = createMemo(() => partScale(entries().map((entry) => entry.parts)))
  const totalMax = createMemo(() => Math.max(1, ...entries().map((entry) => Math.abs(entry.total))))
  const move = (direction: 1 | -1) => setRawPage(clampPage(page() + direction, entries().length))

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
      {
        id: "opencode-tweaks.auto-ranking.close",
        title: "Close the ranking",
        bind: "escape",
        run: () => props.close(),
      },
    ],
  }))

  return (
    <box
      width="100%"
      height="100%"
      flexDirection="column"
      backgroundColor={theme().background?.base}
    >
      <scrollbox flexGrow={1} contentOptions={{ alignItems: "center", paddingTop: 1 }}>
        <box width={width()} flexDirection="column" alignItems="center" gap={compact() ? 1 : 2}>
          <box width="100%" flexDirection="row" justifyContent="space-between" gap={2}>
            <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
              opencode / auto ranking
            </text>
            <text fg={theme().text.muted}>{result()?.title ?? "Auto"}</text>
          </box>

          <Show
            when={!result.error}
            fallback={
              <text fg={theme().text.feedback.error.base} wrapMode="word">
                Could not load the ranking. Reopen the role to try again.
              </text>
            }
          >
            <Show
              when={result()}
              fallback={<text fg={theme().text.muted}>Reading the model catalog…</text>}
            >
              {(report: () => RankingReport) => (
                <>
                  <Poster report={report()} theme={theme()} />
                  <Metrics report={report()} page={page()} pages={pages()} theme={theme()} />

                  <box width="100%" flexDirection="column">
                    <For each={shown()}>
                      {(row) => (
                        <EntryView
                          row={row}
                          partMax={partMax()}
                          totalMax={totalMax()}
                          columns={columns()}
                          barWidth={barWidth()}
                          variantRouting={report().variantRouting}
                          theme={theme()}
                        />
                      )}
                    </For>
                    <Show when={entries().length === 0}>
                      <text fg={theme().text.muted}>No model fits this role right now.</text>
                    </Show>
                  </box>
                </>
              )}
            </Show>
          </Show>
        </box>
      </scrollbox>
      <box width="100%" flexDirection="row" justifyContent="center" paddingBottom={1}>
        <box width={width()}>
          <Footer page={page()} pages={pages()} move={move} close={props.close} theme={theme()} />
        </box>
      </box>
    </box>
  )
}

/** The best score as a block number, with the model that earned it. */
function Poster(props: { readonly report: RankingReport; readonly theme: Context["theme"] }) {
  const top = () => props.report.entries[0]

  return (
    <box alignItems="center" gap={1}>
      <Show when={top()}>
        {(entry: () => RankingEntry) => (
          <>
            <box>
              <For each={bigDigits(entry().total.toFixed(2))}>
                {(row) => (
                  <text selectable={false} fg={props.theme.text.base}>
                    {row}
                  </text>
                )}
              </For>
            </box>
            <box flexDirection="row" gap={1}>
              <text fg={props.theme.text.muted}>TOP SCORE</text>
              <text fg={props.theme.text.base}>{`· ${entry().name}`}</text>
            </box>
          </>
        )}
      </Show>
    </box>
  )
}

function Metrics(props: {
  readonly report: RankingReport
  readonly page: number
  readonly pages: number
  readonly theme: Context["theme"]
}) {
  const top = () => props.report.entries[0]

  return (
    <box width="100%" flexDirection="column" alignItems="center" gap={1}>
      <box width="100%" flexDirection="row" justifyContent="space-around">
        <Metric value="#1" label="best" theme={props.theme} />
        <Metric
          value={String(props.report.entries.length)}
          label="candidates"
          theme={props.theme}
        />
        <Metric value={`${props.page + 1}/${props.pages}`} label="page" theme={props.theme} />
        <Metric
          value={formatContext(props.report.contextTarget)}
          label="ctx target"
          theme={props.theme}
        />
      </box>
      <text fg={props.theme.text.muted}>
        {`${props.report.profile} profile · ${top()?.name ?? "no model"} leads · pages run weakest to strongest`}
      </text>
    </box>
  )
}

function Metric(props: {
  readonly value: string
  readonly label: string
  readonly theme: Context["theme"]
}) {
  return (
    <box alignItems="center">
      <text attributes={TextAttributes.BOLD} fg={props.theme.text.base}>
        {props.value}
      </text>
      <text fg={props.theme.text.muted}>{props.label}</text>
    </box>
  )
}

function EntryView(props: {
  readonly row: RankedEntry
  readonly partMax: number
  readonly totalMax: number
  readonly columns: number
  readonly barWidth: number
  readonly variantRouting: boolean
  readonly theme: Context["theme"]
}) {
  const entry = () => props.row.entry
  const factors = () =>
    RANKING_FACTORS.filter((factor) => Math.abs(entry().parts[factor] ?? 0) > 0.0005)
  const rows = () => chunk(factors(), props.columns)

  const facts = () => {
    const value = entry()
    const price = value.free
      ? "free"
      : value.price > 0
        ? `$${value.price.toFixed(2)}/M`
        : "no price"
    return [
      `ctx ${formatContext(value.context)}`,
      price,
      value.reasoning ? "reasoning" : "",
      value.speed > 0 ? `${value.speed} tok/s` : "speed n/a",
    ]
      .filter((part) => part !== "")
      .join(" · ")
  }

  const variantLine = () => {
    const value = entry()
    if (value.variants === 0) return "-"
    if (!props.variantRouting) return "variant routing off"
    if (!value.variant) return `wanted ${value.effort}/5 → no effort variant`
    return `wanted ${value.effort}/5 → ${value.variant}`
  }

  return (
    <box flexDirection="column" marginBottom={1}>
      <box flexDirection="row" gap={1}>
        <box width={5} flexShrink={0}>
          <text fg={props.theme.text.muted}>{`#${props.row.rank}`}</text>
        </box>
        <text attributes={TextAttributes.BOLD} fg={props.theme.text.base}>
          {entry().name}
        </text>
        <Show when={entry().chosen}>
          <text fg={props.theme.text.feedback.success.base}>● chosen</text>
        </Show>
        <text fg={props.theme.text.muted}>{entry().provider}</text>
      </box>
      <text fg={props.theme.text.muted}>{facts()}</text>

      <Factor
        label="total"
        value={entry().total}
        max={props.totalMax}
        width={props.barWidth}
        color={props.theme.hue.accent[200]}
        bold
        theme={props.theme}
      />

      <For each={rows()}>
        {(pair) => (
          <box flexDirection="row" gap={4}>
            <For each={pair}>
              {(factor) => {
                const missing = () => factor === "speed" && entry().speed === 0
                return (
                  <Factor
                    label={FACTOR_TITLES[factor] ?? factor}
                    value={entry().parts[factor] ?? 0}
                    max={props.partMax}
                    width={props.barWidth}
                    color={
                      missing()
                        ? props.theme.text.muted
                        : (entry().parts[factor] ?? 0) < 0
                          ? props.theme.text.feedback.warning.base
                          : props.theme.text.base
                    }
                    missing={missing()}
                    theme={props.theme}
                  />
                )
              }}
            </For>
          </box>
        )}
      </For>

      <box flexDirection="row" gap={1}>
        <box width={LABEL_WIDTH} flexShrink={0}>
          <text fg={props.theme.text.muted}>variant</text>
        </box>
        <For each={entry().variantList.slice(0, 8)}>
          {(name) => (
            <text
              attributes={name === entry().variant ? TextAttributes.BOLD : 0}
              fg={name === entry().variant ? props.theme.hue.accent[200] : props.theme.text.muted}
            >
              {name === entry().variant ? `[${name}]` : name}
            </text>
          )}
        </For>
        <Show when={entry().variantList.length > 8}>
          <text fg={props.theme.text.muted}>…</text>
        </Show>
        <text fg={props.theme.text.muted}>{`· ${variantLine()}`}</text>
      </box>
    </box>
  )
}

function Factor(props: {
  readonly label: string
  readonly value: number
  readonly max: number
  readonly width: number
  readonly color: string
  readonly bold?: boolean
  readonly missing?: boolean
  readonly theme: Context["theme"]
}) {
  return (
    <box flexDirection="row" gap={1}>
      <box width={LABEL_WIDTH} flexShrink={0}>
        <text fg={props.theme.text.muted}>{props.label}</text>
      </box>
      <text fg={props.color}>{bar(props.value, props.max, props.width)}</text>
      <box width={7} flexShrink={0} justifyContent="flex-end">
        <text
          attributes={props.bold ? TextAttributes.BOLD : 0}
          fg={props.missing ? props.theme.text.muted : props.theme.text.base}
        >
          {props.missing ? "n/a" : signed(props.value)}
        </text>
      </box>
    </box>
  )
}

function Footer(props: {
  readonly page: number
  readonly pages: number
  readonly move: (direction: 1 | -1) => void
  readonly close: () => void
  readonly theme: Context["theme"]
}) {
  return (
    <box width="100%" flexDirection="row" justifyContent="space-between" gap={2}>
      <box flexDirection="row" gap={2}>
        <text
          fg={props.page > 0 ? props.theme.text.base : props.theme.text.muted}
          onMouseUp={() => props.move(-1)}
        >
          ‹ prev
        </text>
        <text
          fg={props.page < props.pages - 1 ? props.theme.text.base : props.theme.text.muted}
          onMouseUp={() => props.move(1)}
        >
          next ›
        </text>
      </box>
      <text fg={props.theme.text.muted} onMouseUp={props.close}>
        left/right pages · esc close
      </text>
    </box>
  )
}

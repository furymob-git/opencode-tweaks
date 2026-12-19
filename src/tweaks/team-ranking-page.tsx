import type { Context } from "@opencode/plugin/tui/context"
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { effortRank } from "../auto/scoring"
import { Auto } from "../rpc"
import {
  bigDigits,
  clampPage,
  FACTOR_TITLES,
  fill,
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
const VALUE_WIDTH = 8
const TRACK = 30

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
 * rectangles, its effort ladder and the model the team routes.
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
  return (
    <box width="100%" flexDirection="column" alignItems="center" gap={1}>
      <box width="100%" flexDirection="row" justifyContent="space-around">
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
        <Metric value={props.report.profile} label="profile" theme={props.theme} />
      </box>
      <text fg={props.theme.text.muted}>
        weighted contribution per factor · longer is better · cost counts negative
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
  readonly variantRouting: boolean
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
    return [
      `ctx ${formatContext(value.context)}`,
      price,
      value.reasoning ? "reasoning" : "",
      value.speed > 0 ? `${value.speed} tok/s` : "speed n/a",
    ]
      .filter((part) => part !== "")
      .join(" · ")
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
          <text fg={props.theme.text.feedback.success.base}>● routed</text>
        </Show>
        <text fg={props.theme.text.muted}>{entry().provider}</text>
      </box>
      <box paddingLeft={6}>
        <text fg={props.theme.text.muted}>{facts()}</text>
      </box>

      <box paddingLeft={6} paddingTop={1} flexDirection="column">
        <Factor
          label="total"
          value={entry().total}
          max={props.totalMax}
          color={props.theme.hue.accent[200]}
          bold
          theme={props.theme}
        />
        <For each={RANKING_FACTORS}>
          {(factor) => {
            const value = () => entry().parts[factor] ?? 0
            // No speed sample, or no benchmark profile: the factor still
            // counts its neutral value in the total, so say so instead of
            // drawing a full bar that looks like a maximum.
            const missing = () =>
              (factor === "speed" && entry().speed === 0) ||
              (factor === "capability" && !entry().benchmarked)
            return (
              <Factor
                label={FACTOR_TITLES[factor] ?? factor}
                value={value()}
                max={props.partMax}
                color={
                  missing()
                    ? props.theme.text.muted
                    : value() < 0
                      ? props.theme.text.feedback.warning.base
                      : props.theme.text.base
                }
                missing={missing()}
                missingText={factor === "capability" ? signed(value()) : undefined}
                note={factor === "capability" && !entry().benchmarked ? "neutral" : undefined}
                theme={props.theme}
              />
            )
          }}
        </For>
      </box>

      <box paddingLeft={6} paddingTop={1} flexDirection="row" gap={1}>
        <box width={LABEL_WIDTH} flexShrink={0}>
          <text fg={props.theme.text.muted}>variant</text>
        </box>
        <Show
          when={entry().variantList.length > 0}
          fallback={<text fg={props.theme.text.muted}>-</text>}
        >
          <For each={entry().variantList.slice(0, 8)}>
            {(name) => {
              const selected = () => name === entry().variant
              const rank = effortRank(name)
              return (
                <text
                  attributes={selected() ? TextAttributes.BOLD : 0}
                  fg={selected() ? props.theme.hue.accent[200] : props.theme.text.muted}
                >
                  {`${selected() ? "[" : ""}${name}${rank === undefined ? "" : ` ${rank}`}${selected() ? "]" : ""}`}
                </text>
              )
            }}
          </For>
        </Show>
        <text fg={props.theme.text.muted}>
          {props.variantRouting ? `· wants ${entry().effort}/5` : "· variant routing off"}
        </text>
      </box>
    </box>
  )
}

/** One labeled bar: a solid background rectangle on a fixed track. */
function Factor(props: {
  readonly label: string
  readonly value: number
  readonly max: number
  readonly color: string
  readonly bold?: boolean
  readonly missing?: boolean
  readonly missingText?: string
  readonly note?: string
  readonly theme: Context["theme"]
}) {
  const cells = () => (props.missing ? 0 : fill(props.value, props.max, TRACK))

  return (
    <box flexDirection="row" gap={1}>
      <box width={LABEL_WIDTH} flexShrink={0}>
        <text fg={props.theme.text.muted}>{props.label}</text>
      </box>
      <box width={TRACK} height={1} flexShrink={0} flexDirection="row">
        <Show when={cells() > 0}>
          <box width={cells()} height={1} backgroundColor={props.color} />
        </Show>
      </box>
      <box width={VALUE_WIDTH} flexShrink={0} justifyContent="flex-end">
        <text
          attributes={props.bold ? TextAttributes.BOLD : 0}
          fg={props.missing ? props.theme.text.muted : props.theme.text.base}
        >
          {props.missing ? (props.missingText ?? "n/a") : signed(props.value)}
        </text>
      </box>
      <Show when={props.note}>
        <text fg={props.theme.text.muted}>{props.note}</text>
      </Show>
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

import type { Context } from "@opencode/plugin/tui/context"
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { For, Show } from "solid-js"
import { Auto } from "../rpc"

function workspaceDirectory(context: Context): string | undefined {
  if (context.location?.directory) return context.location.directory
  try {
    return context.data.location.default().directory
  } catch {
    return undefined
  }
}

interface SourceRow {
  readonly id: string
  readonly title: string
  readonly ok: boolean
  readonly models: number
  readonly scores: number
  readonly error?: string
  readonly fetchedAt?: number
}

interface LeaderRow {
  readonly skill: string
  readonly models: readonly string[]
}

interface BenchReport {
  readonly generatedAt: number
  readonly sources: readonly SourceRow[]
  readonly models: number
  readonly profiles: number
  readonly coverage: number
  readonly leaders: readonly LeaderRow[]
}

/**
 * Shows the benchmark report and, on request, refetches the stale sources.
 * Every source is a free public GET, so a refresh costs nothing but time.
 */
export async function openAutoBenchDialog(context: Context, refresh = false): Promise<void> {
  const directory = workspaceDirectory(context)
  const result = (await context.client
    .rpc(Auto)
    .benchmarks({ refresh }, directory ? { location: { directory } } : undefined)) as BenchReport

  context.ui.dialog.show(() => (
    <BenchDialog
      context={context}
      report={result}
      refresh={refresh}
      close={() => context.ui.dialog.clear()}
    />
  ))
}

function sourceLine(source: SourceRow): string {
  const state = source.ok ? "ok" : "offline"
  const error = source.error ? ` · ${source.error}` : ""
  return `${source.title} · ${state} · ${source.models} models · ${source.scores} scores${error}`
}

function BenchDialog(props: {
  readonly context: Context
  readonly report: BenchReport
  readonly refresh: boolean
  readonly close: () => void
}) {
  const theme = () => props.context.theme
  const dimensions = useTerminalDimensions()
  const width = () => Math.max(40, Math.min(140, dimensions().width - 8))
  const height = () => Math.max(8, Math.min(28, dimensions().height - 8))
  const online = () => props.report.sources.filter((source) => source.ok).length
  const when = () =>
    props.report.generatedAt > 0
      ? new Date(props.report.generatedAt).toLocaleString()
      : "never refreshed"

  return (
    <box flexDirection="column" gap={1} width={width()}>
      <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
        Auto benchmarks
      </text>
      <text fg={theme().text.muted}>
        {`${online()}/${props.report.sources.length} sources · ${props.report.models} models resolved · ${Math.round(props.report.coverage * 100)}% coverage`}
      </text>
      <text fg={theme().text.muted}>
        {when()}
        {props.refresh ? " · fresh fetch" : ""}
      </text>
      <scrollbox height={height()} width={width()}>
        <For each={props.report.sources}>
          {(source) => (
            <text wrapMode="none" fg={source.ok ? theme().text.base : theme().text.muted}>
              {sourceLine(source)}
            </text>
          )}
        </For>
        <Show when={props.report.leaders.length > 0}>
          <text fg={theme().text.muted}> </text>
          <For each={props.report.leaders}>
            {(leader) => (
              <text wrapMode="none">{`${leader.skill}: ${leader.models.join(", ")}`}</text>
            )}
          </For>
        </Show>
        <Show when={props.report.sources.length === 0}>
          <text fg={theme().text.muted}>No benchmark data yet. Run /auto benchmarks refresh.</text>
        </Show>
      </scrollbox>
      <text fg={theme().text.muted} onMouseUp={props.close}>
        esc close
      </text>
    </box>
  )
}

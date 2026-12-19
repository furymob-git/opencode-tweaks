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

interface CalibrationEntry {
  readonly model: string
  readonly passed: number
  readonly total: number
  readonly agreement: number
  readonly score: number
}

/**
 * Probes the zero-cost models on small tasks from the workspace and shows the
 * report. The server only ever calls free models, so opening it costs nothing.
 */
export async function openAutoCalibrateDialog(context: Context): Promise<void> {
  const directory = workspaceDirectory(context)
  // JSON Schema methods return unknown to the client; the RPC contract is the
  // source of this shape.
  const result = (await context.client
    .rpc(Auto)
    .calibrate({ models: 2, tasks: 2 }, directory ? { location: { directory } } : undefined)) as {
    entries: readonly CalibrationEntry[]
    skipped: readonly string[]
    calls: number
  }

  context.ui.dialog.show(() => (
    <CalibrationDialog
      context={context}
      entries={result.entries}
      skipped={result.skipped}
      calls={result.calls}
      close={() => context.ui.dialog.clear()}
    />
  ))
}

function line(entry: CalibrationEntry): string {
  const score = entry.score.toFixed(3)
  const agreement = Math.round(entry.agreement * 100)
  return `${entry.model} · ${entry.passed}/${entry.total} · ${agreement}% agreement · score ${score}`
}

function CalibrationDialog(props: {
  readonly context: Context
  readonly entries: readonly CalibrationEntry[]
  readonly skipped: readonly string[]
  readonly calls: number
  readonly close: () => void
}) {
  const theme = () => props.context.theme
  const dimensions = useTerminalDimensions()
  const width = () => Math.max(40, Math.min(140, dimensions().width - 8))
  const height = () => Math.max(8, Math.min(28, dimensions().height - 8))

  return (
    <box flexDirection="column" gap={1} width={width()}>
      <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
        Auto calibration
      </text>
      <text fg={theme().text.muted}>
        {props.calls} calls · {props.skipped.length} paid or unavailable models skipped
      </text>
      <scrollbox height={height()} width={width()}>
        <For each={props.entries}>{(entry) => <text wrapMode="none">{line(entry)}</text>}</For>
        <Show when={props.entries.length === 0}>
          <text fg={theme().text.muted}>
            No free model answered. Check the model pool and the provider limits.
          </text>
        </Show>
      </scrollbox>
      <text fg={theme().text.muted} onMouseUp={props.close}>
        esc close
      </text>
    </box>
  )
}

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

function clip(line: string, max = 220): string {
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * Shows the newest Auto trace: one JSONL span per line, newest turn first.
 * The trace is read through the RPC because it lives in the server's storage.
 */
export async function openAutoTraceDialog(context: Context): Promise<void> {
  const directory = workspaceDirectory(context)
  // JSON Schema methods return unknown to the client; the RPC contract is the
  // source of this shape.
  const result = (await context.client
    .rpc(Auto)
    .trace({}, directory ? { location: { directory } } : undefined)) as {
    turn: string
    content: string
  }

  const lines = result.content
    .split(/\r?\n/)
    .filter((line: string) => line.trim().length > 0)
    .map((line: string) => clip(line))

  context.ui.dialog.show(() => (
    <TraceDialog
      context={context}
      turn={result.turn}
      lines={lines}
      close={() => context.ui.dialog.clear()}
    />
  ))
}

function TraceDialog(props: {
  readonly context: Context
  readonly turn: string
  readonly lines: readonly string[]
  readonly close: () => void
}) {
  const theme = () => props.context.theme
  const dimensions = useTerminalDimensions()
  const width = () => Math.max(40, Math.min(140, dimensions().width - 8))
  const height = () => Math.max(8, Math.min(28, dimensions().height - 8))

  return (
    <box flexDirection="column" gap={1} width={width()}>
      <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
        Auto trace
      </text>
      <text fg={theme().text.muted}>
        {props.turn ? `turn ${props.turn}` : "No trace recorded yet."}
      </text>
      <scrollbox height={height()} width={width()}>
        <For each={props.lines}>
          {(line) => (
            <text fg={theme().text.muted} wrapMode="none">
              {line}
            </text>
          )}
        </For>
        <Show when={props.lines.length === 0}>
          <text fg={theme().text.muted}>
            Run an Auto turn first; spans record plans, delegates and merges.
          </text>
        </Show>
      </scrollbox>
      <text fg={theme().text.muted} onMouseUp={props.close}>
        esc close
      </text>
    </box>
  )
}

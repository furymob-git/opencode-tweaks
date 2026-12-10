import { usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { ScrollBoxRenderable } from "@opentui/core"
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js"
import {
  formatBytes,
  formatCompact,
  formatTimestamp,
  type PortableSummary,
  portableSummary,
  summarizeProject,
} from "../info/summary"
import { formatElapsed } from "../progress/plan"
import { errorText } from "../quota/format"
import { formatCost } from "../usage/cost"
import type { InfoSection } from "./info-sections"
import type { PortableController, PortableScanView } from "./portable-sync"
import type { ProgressController } from "./progress-sync"
import { tweaks } from "./registry"
import type { SettingsStore } from "./settings"

export function InfoPanel(props: {
  readonly context: Context
  readonly store: SettingsStore
  readonly portable: PortableController
  readonly progress: ProgressController
  readonly section: InfoSection
  readonly height: number
  /** Reload the portable scan when the parent increments this number. */
  readonly refresh: number
  readonly onScroll: (scroll: ScrollBoxRenderable | undefined) => void
}) {
  const [scan, setScan] = createSignal<PortableScanView>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let disposed = false

  async function load(): Promise<void> {
    if (props.section.id !== "portable") return

    setLoading(true)
    setError(undefined)
    try {
      const result = await props.portable.scan()
      if (!disposed) setScan(result)
    } catch (cause) {
      if (!disposed) setError(errorText(cause))
    } finally {
      if (!disposed) setLoading(false)
    }
  }

  onMount(() => {
    if (props.section.id === "portable") void load()
  })
  onCleanup(() => {
    disposed = true
  })

  createEffect(
    on(
      () => props.section.id,
      (id) => {
        if (id === "portable") void load()
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => props.refresh,
      () => {
        if (props.refresh > 0 && props.section.id === "portable") void load()
      },
      { defer: true },
    ),
  )

  const theme = () => props.context.theme
  const directory = () => {
    if (props.context.location?.directory) return props.context.location.directory
    try {
      return props.context.data.location.default().directory
    } catch {
      return ""
    }
  }
  const project = createMemo(() =>
    summarizeProject(
      props.context.data.session.list(),
      directory(),
      (sessionID) => props.context.data.session.status(sessionID) === "running",
    ),
  )
  const branch = createMemo(() => {
    try {
      return props.context.data.location.vcs.info()?.branch?.current ?? "-"
    } catch {
      return "-"
    }
  })
  const portableTotals = createMemo(() => {
    const view = scan()
    return view ? portableSummary(view.rows) : undefined
  })
  const progress = () => props.progress.stats()
  const enabledTweaks = createMemo(() => {
    let on = 0
    let total = 0
    for (const tweak of tweaks) {
      const enabled = tweak.settings.find((setting) => setting.id === "enabled")
      if (!enabled) continue
      total += 1
      if (props.store.read(tweak, enabled).value === true) on += 1
    }
    return `${on} of ${total}`
  })
  const sessions = () => {
    const current = project()
    return current.running > 0
      ? `${current.sessions} (${current.running} running)`
      : String(current.sessions)
  }

  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <text fg={theme().text.muted} wrapMode="word">
        {props.section.description}
      </text>
      <scrollbox
        maxHeight={props.height}
        scrollbarOptions={{ visible: false }}
        ref={(renderable) => props.onScroll(renderable)}
      >
        <box flexDirection="column" paddingTop={1}>
          <Show when={props.section.id === "project"}>
            <Row
              label="Workspace"
              value={directory() ? props.context.ui.format.path(directory()) : "-"}
            />
            <Row label="Branch" value={branch()} />
            <Row label="Sessions" value={sessions()} />
            <Row label="Tokens" value={formatCompact(project().tokens)} />
            <Row label="Cost" value={formatCost(project().cost)} />
            <Row label="Last activity" value={formatTimestamp(project().lastUpdated)} />
          </Show>

          <Show when={props.section.id === "progress"}>
            <Row label="Bars shown" value={String(progress().bars)} />
            <Row label="Plans read" value={String(progress().plans)} />
            <Row label="Completed turns" value={String(progress().completed)} />
            <Row label="Commands run" value={String(progress().commands)} />
            <Row label="Tracked time" value={formatElapsed(progress().trackedMs)} />
            <Row label="Last bar" value={formatTimestamp(progress().lastAt)} />
          </Show>

          <Show when={props.section.id === "portable"}>
            <Show
              when={portableTotals()}
              fallback={<Row label="Files" value={loading() ? "scanning..." : "-"} />}
            >
              {(summary: Accessor<PortableSummary>) => (
                <>
                  <Row label="Files" value={String(summary().files)} />
                  <Row label="Locked" value={String(summary().locked)} />
                  <Row label="Invalid" value={String(summary().invalid)} />
                  <Row label="Size" value={formatBytes(summary().size)} />
                </>
              )}
            </Show>
            <Show when={scan()}>
              {(view: Accessor<PortableScanView>) => (
                <Row label="Directory" value={props.context.ui.format.path(view().directory)} />
              )}
            </Show>
            <Show when={error()}>
              <text fg={theme().text.feedback.warning.base} wrapMode="word">
                {error()}
              </text>
            </Show>
          </Show>

          <Show when={props.section.id === "tweaks"}>
            <Row label="Enabled" value={enabledTweaks()} />
          </Show>

          <Show when={props.section.id === "prompt"}>
            <Row label="Tokens added" value="0" tone="good" />
          </Show>
        </box>
      </scrollbox>
    </box>
  )
}

function Row(props: { readonly label: string; readonly value: string; readonly tone?: "good" }) {
  const context = usePlugin()
  const color = () =>
    props.tone === "good" ? context.theme.text.feedback.success.base : context.theme.text.base

  return (
    <box flexDirection="row" justifyContent="space-between" gap={2}>
      <text fg={context.theme.text.muted} flexShrink={0}>
        {props.label}
      </text>
      <text fg={color()} wrapMode="none" overflow="hidden" flexShrink={1}>
        {props.value}
      </text>
    </box>
  )
}

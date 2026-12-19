import { usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { CliRenderEvents, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { type Accessor, createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { autoTweak } from "./auto"
import type { AutoController } from "./auto-sync"
import { InfoPanel } from "./info-panel"
import { type InfoSection, infoSections } from "./info-sections"
import { filterRows, groupRows, type MenuRow, moveRow, orderedRows } from "./menu-model"
import type { PortableController } from "./portable-sync"
import { progressTweak } from "./progress"
import type { ProgressController } from "./progress-sync"
import { tweaks } from "./registry"
import type { SettingsStore } from "./settings"
import {
  cycleEntry,
  displayValue,
  entryLabel,
  entryValue,
  type ListEntry,
  type ListSource,
  listEntries,
  listValues,
  nextValue,
  setEntry,
  type Tweak,
  type TweakSetting,
} from "./types"

/**
 * The insets OpenCode's own dialogs use: the dialog pads its content by three
 * cells, and the list adds one more for the selection bar. Keeping the same
 * numbers makes this menu line up with `/settings` and `/theme`.
 */
const DIALOG_INSET = 3
const LIST_INSET = DIALOG_INSET + 1

interface Row extends MenuRow {
  readonly description: string
  readonly footer: () => string
  readonly activate: () => void | Promise<void>
  readonly cycle?: (direction: 1 | -1) => Promise<void>
  readonly reset?: () => Promise<void>
  /** Rows with a value show `‹ value ›` while selected instead of the open arrow. */
  readonly cycleable?: boolean
}

type View =
  | { readonly kind: "tweaks" }
  | { readonly kind: "tweak"; readonly tweak: Tweak }
  | { readonly kind: "list"; readonly tweak: Tweak; readonly setting: TweakSetting }
  | { readonly kind: "info"; readonly section: InfoSection }

export interface TweaksServices {
  readonly portable: PortableController
  readonly progress: ProgressController
  readonly auto: AutoController
}

type DisplayRow =
  | { readonly kind: "category"; readonly title: string }
  | { readonly kind: "row"; readonly row: Row }

interface DialogProps {
  readonly context: Context
  readonly store: SettingsStore
  readonly services: TweaksServices
  readonly close: () => void
}

const tweakRowID = (tweak: Tweak) => `tweak:${tweak.id}`
const settingRowID = (tweak: Tweak, setting: TweakSetting) => `setting:${tweak.id}.${setting.id}`
const entryRowID = (setting: TweakSetting, entry: ListEntry) => `entry:${setting.id}.${entry.id}`
const infoRowID = (section: InfoSection) => `info:${section.id}`

/**
 * Opens the tweak list in one dialog that never closes while values change.
 * The layout follows OpenCode's own settings screen: search in the title row,
 * edge-to-edge rows with a selection bar, the selected row's description below
 * the list, and values that show their own `←/→` and `enter` hints.
 */
export async function openTweaksMenu(
  context: Context,
  store: SettingsStore,
  services: TweaksServices,
): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      resolve()
    }

    context.ui.dialog.show(
      () => (
        <TweaksDialog
          context={context}
          store={store}
          services={services}
          close={() => context.ui.dialog.clear()}
        />
      ),
      settle,
    )
  })
}

function TweaksDialog(props: DialogProps) {
  const theme = () => props.context.theme.surface("dialog")
  const dimensions = useTerminalDimensions()
  const [infoRefresh, setInfoRefresh] = createSignal(0)
  const [view, setView] = createSignal<View>({ kind: "tweaks" })
  const [filter, setFilter] = createSignal("")
  const firstTweak = tweaks[0]
  const [selectedID, setSelectedID] = createSignal<string | undefined>(
    firstTweak ? tweakRowID(firstTweak) : undefined,
  )
  const [saving, setSaving] = createSignal(false)

  let scroll: ScrollBoxRenderable | undefined
  let infoScroll: ScrollBoxRenderable | undefined
  let pendingScroll: (() => void) | undefined

  function scrollInfo(delta: number): void {
    infoScroll?.scrollBy(delta)
  }

  /** The catalog a list setting's entries are resolved against. */
  function listSource(): ListSource {
    return {
      models: props.context.data.location.model.list() ?? [],
      providers: props.context.data.location.provider.list() ?? [],
    }
  }

  async function afterSetting(tweak: Tweak) {
    if (tweak.id === progressTweak.id) void props.services.progress.configure()
    if (tweak.id === autoTweak.id) void props.services.auto.configure()
  }

  async function cycleSetting(tweak: Tweak, setting: TweakSetting, direction: 1 | -1) {
    const current = props.store.read(tweak, setting).value
    const next = nextValue(setting, current, direction)
    if (next === undefined) return
    await props.store.set(tweak, setting, next)
    await afterSetting(tweak)
  }

  async function cycleListEntry(
    tweak: Tweak,
    setting: TweakSetting,
    entry: ListEntry,
    direction: 1 | -1,
  ) {
    const values = listValues(props.store.read(tweak, setting).value)
    const next = cycleEntry(entry, entryValue(entry, values), direction)
    if (next === undefined) return
    await props.store.set(tweak, setting, setEntry(values, entry.id, next))
    await afterSetting(tweak)
  }

  async function resetSetting(tweak: Tweak, setting: TweakSetting) {
    await props.store.reset(tweak, setting)
    await afterSetting(tweak)
  }

  async function run(action: () => void | Promise<void>) {
    if (saving()) return

    setSaving(true)
    try {
      await action()
    } catch (error) {
      props.context.ui.toast.show({
        variant: "error",
        title: "Tweaks",
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSaving(false)
    }
  }

  function summarize(tweak: Tweak): string {
    const enabled = tweak.settings.find((setting) => setting.id === "enabled")
    if (enabled) return displayValue(enabled, props.store.read(tweak, enabled).value)

    return tweak.settings.length === 1 ? "1 setting" : `${tweak.settings.length} settings`
  }

  function openTweak(tweak: Tweak) {
    const first = tweak.settings[0]
    setFilter("")
    setSelectedID(first ? settingRowID(tweak, first) : undefined)
    setView({ kind: "tweak", tweak })
  }

  function openList(tweak: Tweak, setting: TweakSetting) {
    const first = listEntries(setting, listSource())[0]
    setFilter("")
    setSelectedID(first ? entryRowID(setting, first) : undefined)
    setView({ kind: "list", tweak, setting })
  }

  function openInfo(section: InfoSection) {
    setFilter("")
    setView({ kind: "info", section })
  }

  function goBack() {
    const current = view()
    if (current.kind === "info") {
      setFilter("")
      setSelectedID(infoRowID(current.section))
      setView({ kind: "tweaks" })
      return
    }

    if (current.kind === "list") {
      setFilter("")
      setSelectedID(settingRowID(current.tweak, current.setting))
      setView({ kind: "tweak", tweak: current.tweak })
      return
    }

    if (current.kind === "tweak") {
      setFilter("")
      setSelectedID(tweakRowID(current.tweak))
      setView({ kind: "tweaks" })
      return
    }

    props.close()
  }

  function tweakRows(): Row[] {
    return tweaks.map((tweak) => ({
      id: tweakRowID(tweak),
      title: tweak.title,
      category: tweak.section,
      description: tweak.description,
      footer: () => summarize(tweak),
      activate: () => openTweak(tweak),
    }))
  }

  function infoRows(): Row[] {
    return infoSections.map((section) => ({
      id: infoRowID(section),
      title: section.title,
      category: "Info",
      description: section.description,
      footer: () => "",
      activate: () => openInfo(section),
    }))
  }

  function settingRows(tweak: Tweak): Row[] {
    return tweak.settings.map((setting) => ({
      id: settingRowID(tweak, setting),
      title: setting.title,
      category: setting.category,
      description: setting.description,
      footer: () => displayValue(setting, props.store.read(tweak, setting).value, listSource()),
      activate: () =>
        setting.kind === "list" ? openList(tweak, setting) : cycleSetting(tweak, setting, 1),
      ...(setting.kind === "list"
        ? {}
        : { cycle: (direction: 1 | -1) => cycleSetting(tweak, setting, direction) }),
      reset: () => resetSetting(tweak, setting),
      cycleable: setting.kind !== "list",
    }))
  }

  function listRows(tweak: Tweak, setting: TweakSetting): Row[] {
    return listEntries(setting, listSource()).map((entry) => ({
      id: entryRowID(setting, entry),
      title: entry.label,
      category: setting.title,
      description: entry.detail ?? setting.description,
      footer: () => entryLabel(entry, listValues(props.store.read(tweak, setting).value)),
      activate: () => cycleListEntry(tweak, setting, entry, 1),
      cycle: (direction) => cycleListEntry(tweak, setting, entry, direction),
      reset: () => resetSetting(tweak, setting),
      cycleable: true,
    }))
  }

  const rows = createMemo<Row[]>(() => {
    const current = view()
    if (current.kind === "tweaks") return [...tweakRows(), ...infoRows()]
    if (current.kind === "tweak") return settingRows(current.tweak)
    if (current.kind === "list") return listRows(current.tweak, current.setting)
    return []
  })

  const visible = createMemo(() => filterRows(rows(), filter()))

  const display = createMemo<DisplayRow[]>(() => {
    // Both the tweak list and a tweak's settings group their rows, like the
    // settings screen, so sections stay visible and search skips empty ones.
    const result: DisplayRow[] = []
    for (const [category, group] of groupRows(visible())) {
      if (category) result.push({ kind: "category", title: category })
      for (const row of group) result.push({ kind: "row", row })
    }

    return result
  })

  const ordered = createMemo(() => orderedRows(visible()))
  const selected = createMemo(() => ordered().find((row) => row.id === selectedID()))
  const placeholder = createMemo(() => {
    const current = view()
    if (current.kind === "tweak") return "Search settings"
    if (current.kind === "list") return "Search entries"
    return "Search tweaks and info"
  })
  const currentInfo = createMemo(() => {
    const current = view()
    return current.kind === "info" ? current.section : undefined
  })
  // The tweak's own name fills the title line the search box took over, so the
  // screen still says which tweak it is listing.
  const subtitle = createMemo(() => {
    const current = view()
    if (current.kind === "tweak") return current.tweak.title
    if (current.kind === "list") return `${current.tweak.title} · ${current.setting.title}`
    return undefined
  })
  const height = createMemo(() => Math.max(3, Math.floor(dimensions().height / 2) - 6))

  function move(delta: number) {
    if (currentInfo()) {
      scrollInfo(delta)
      return
    }
    const next = moveRow(ordered(), selectedID(), delta)
    if (next) setSelectedID(next.id)
  }

  function activate(row = selected()) {
    if (currentInfo()) return
    if (row) void run(row.activate)
  }

  function cycle(direction: 1 | -1) {
    if (currentInfo()) return
    const runCycle = selected()?.cycle
    if (runCycle) void run(() => runCycle(direction))
  }

  function reset() {
    if (currentInfo()) {
      setInfoRefresh((value) => value + 1)
      return
    }
    const runReset = selected()?.reset
    if (runReset) void run(runReset)
  }

  function updateFilter(value: string) {
    setFilter(value)
    setSelectedID(orderedRows(filterRows(rows(), value))[0]?.id)
  }

  // Keep a valid selection when the filter changes the list.
  createEffect(() => {
    const list = ordered()
    if (list.length === 0) {
      if (selectedID() !== undefined) setSelectedID(undefined)
      return
    }

    if (!list.some((row) => row.id === selectedID())) setSelectedID(list[0]?.id)
  })

  // Keep the selected row inside the scroll viewport.
  createEffect(() => {
    if (currentInfo()) return
    const id = selectedID()
    if (!id) return

    const index = display().findIndex((item) => item.kind === "row" && item.row.id === id)
    if (index < 0) return

    if (pendingScroll) props.context.renderer.off(CliRenderEvents.FRAME, pendingScroll)
    pendingScroll = () => {
      pendingScroll = undefined
      if (!scroll) return

      const target = scroll.getChildren()[index]
      if (!target) return

      const y = target.y - scroll.y
      if (y >= scroll.height) scroll.scrollBy(y - scroll.height + 1)
      if (y < 0) scroll.scrollBy(y)
    }
    props.context.renderer.once(CliRenderEvents.FRAME, pendingScroll)
    props.context.renderer.requestRender()
  })

  props.context.keymap.layer(() => ({
    mode: "modal",
    priority: 10,
    commands: [
      {
        id: "opencode-tweaks.dialog.up",
        bind: "up",
        run: () => move(-1),
      },
      {
        id: "opencode-tweaks.dialog.down",
        bind: "down",
        run: () => move(1),
      },
      {
        id: "opencode-tweaks.dialog.enter",
        bind: "return",
        run: () => activate(),
      },
      {
        id: "opencode-tweaks.dialog.left",
        bind: "left",
        enabled: () => view().kind === "tweak" || view().kind === "list",
        run: () => cycle(-1),
      },
      {
        id: "opencode-tweaks.dialog.right",
        bind: "right",
        enabled: () => view().kind === "tweak" || view().kind === "list",
        run: () => cycle(1),
      },
      {
        id: "opencode-tweaks.dialog.reset",
        bind: "ctrl+r",
        enabled: () => view().kind === "tweak" || view().kind === "list" || view().kind === "info",
        run: () => reset(),
      },
      {
        id: "opencode-tweaks.dialog.back",
        bind: "escape",
        run: () => goBack(),
      },
    ],
  }))

  return (
    <box
      flexDirection="column"
      gap={1}
      paddingLeft={DIALOG_INSET}
      paddingRight={DIALOG_INSET}
      paddingBottom={1}
    >
      <Show when={currentInfo()}>
        {(section: Accessor<InfoSection>) => (
          <box
            flexDirection="row"
            gap={2}
            paddingLeft={LIST_INSET - DIALOG_INSET}
            paddingRight={LIST_INSET - DIALOG_INSET}
            justifyContent="space-between"
          >
            <text fg={theme().text.base} flexGrow={1} overflow="hidden" wrapMode="none">
              {section().title}
            </text>
            <text fg={theme().text.muted} onMouseUp={goBack}>
              esc
            </text>
          </box>
        )}
      </Show>

      <Show when={!currentInfo()}>
        <box
          flexDirection="column"
          paddingLeft={LIST_INSET - DIALOG_INSET}
          paddingRight={LIST_INSET - DIALOG_INSET}
        >
          <box flexDirection="row" justifyContent="space-between" gap={2}>
            <input
              flexGrow={1}
              value={filter()}
              onInput={updateFilter}
              focusedBackgroundColor={theme().background.formfield.focused}
              cursorColor={theme().text.base}
              focusedTextColor={theme().text.formfield.base}
              placeholder={placeholder()}
              placeholderColor={theme().text.muted}
              ref={(renderable) => {
                setTimeout(() => {
                  if (!renderable.isDestroyed) renderable.focus()
                }, 1)
              }}
            />
            <text fg={theme().text.muted} onMouseUp={goBack}>
              esc
            </text>
          </box>
          <Show when={subtitle()}>
            <text fg={theme().text.muted} wrapMode="word">
              {subtitle()}
            </text>
          </Show>
        </box>
      </Show>

      <Show when={currentInfo()}>
        {(section: Accessor<InfoSection>) => (
          <InfoPanel
            context={props.context}
            store={props.store}
            portable={props.services.portable}
            progress={props.services.progress}
            section={section()}
            height={height()}
            refresh={infoRefresh()}
            onScroll={(renderable) => {
              infoScroll = renderable
            }}
          />
        )}
      </Show>

      <Show when={!currentInfo()}>
        <box marginLeft={-DIALOG_INSET} marginRight={-DIALOG_INSET}>
          <scrollbox
            maxHeight={height()}
            scrollbarOptions={{ visible: false }}
            ref={(renderable) => {
              scroll = renderable
            }}
          >
            <Show
              when={display().length > 0}
              fallback={
                <box paddingLeft={LIST_INSET} paddingRight={LIST_INSET}>
                  <text fg={theme().text.muted}>No results found</text>
                </box>
              }
            >
              <For each={display()}>
                {(item, index) =>
                  item.kind === "category" ? (
                    <box paddingTop={index() === 0 ? 0 : 1} paddingLeft={LIST_INSET}>
                      <text fg={theme().text.muted}>{item.title}</text>
                    </box>
                  ) : (
                    <RowView
                      row={item.row}
                      active={item.row.id === selectedID()}
                      onHover={() => setSelectedID(item.row.id)}
                      onActivate={() => activate(item.row)}
                    />
                  )
                }
              </For>
            </Show>
          </scrollbox>
          {/* A row is reserved as soon as one option has a description, so the dialog keeps its height. */}
          <box paddingTop={1} paddingLeft={LIST_INSET} paddingRight={LIST_INSET} flexShrink={0}>
            <text fg={theme().surface("dialog.footer").text.muted} wrapMode="word">
              {selected()?.description ?? " "}
            </text>
          </box>
        </box>
      </Show>
    </box>
  )
}

function RowView(props: {
  readonly row: Row
  readonly active: boolean
  readonly onHover: () => void
  readonly onActivate: () => void
}) {
  const theme = useDialogTheme()
  const active = () => props.active
  const value = () => {
    const text = props.row.footer()
    // The value keeps its column as the selection moves: the arrows and the
    // open arrow live inside the same two leading and trailing spaces.
    if (!active()) return `  ${text}  `
    return props.row.cycleable ? `‹ ${text} ›` : `  ${text} ↵`
  }

  return (
    <box
      flexDirection="row"
      onMouseDown={props.onHover}
      onMouseMove={props.onHover}
      onMouseUp={props.onActivate}
    >
      <text width={1} flexShrink={0} fg={theme().text.formfield.focused}>
        {active() ? "┃" : " "}
      </text>
      <box
        flexDirection="row"
        flexGrow={1}
        paddingLeft={LIST_INSET - 1}
        paddingRight={LIST_INSET}
        gap={1}
        backgroundColor={active() ? theme().background.action.primary.focused : undefined}
      >
        <text
          flexGrow={1}
          overflow="hidden"
          wrapMode="none"
          fg={active() ? theme().text.action.primary.focused : theme().text.base}
        >
          {props.row.title}
        </text>
        <box flexShrink={0} marginRight={-2}>
          {/* The value is a choice, so it keeps the primary color while selected, like DialogSelectChoice. */}
          <text fg={active() ? theme().text.action.primary.focused : theme().text.muted}>
            {value()}
          </text>
        </box>
      </box>
    </box>
  )
}

function useDialogTheme() {
  const context = usePlugin()
  return () => context.theme.surface("dialog")
}

import type { Context } from "@opencode/plugin/tui/context"
import { createEffect, onCleanup } from "solid-js"
import { autoSetting, autoTweak } from "./auto"
import { type ModelNote, modelNames } from "./model-note"
import type { SettingsStore } from "./settings"

/**
 * Drives the composer marker: it marks the model line only while Auto is on,
 * the conductor model is routed, and the composer's live selection is that
 * routed model. A Shift+Tab or a `/model` change therefore updates at once.
 */
export function ModelNoteMarker(props: {
  readonly context: Context
  readonly store: SettingsStore
  readonly note: ModelNote
}) {
  createEffect(() => {
    const enabled =
      props.store.read(autoTweak, autoSetting("enabled")).value === true &&
      props.store.read(autoTweak, autoSetting("conductorModel")).value === "auto"
    if (!enabled) {
      props.note.show(undefined)
      return
    }

    const context = props.context
    const live = context.ui.model.current()
    const variant = live?.variant
    const agents = context.data.location.agent.list() ?? []
    const autoAgent = agents.find((entry) => entry.id === "auto")
    // Anchoring on Auto's own label is what keeps Build from being marked:
    // the row shows the agent the composer is on, not the last submitted one.
    const labels = autoAgent ? [autoAgent.id, autoAgent.name] : []
    const names = modelNames({
      model: () => (live ? { ...live, ...(variant ? { variant } : {}) } : undefined),
      agents: () =>
        agents.map((entry) => ({
          id: entry.id,
          ...(entry.model ? { model: entry.model } : {}),
        })),
      models: () =>
        context.data.location.model.list()?.map((entry) => ({
          providerID: entry.providerID,
          id: entry.id,
          name: entry.name,
        })),
      providers: () =>
        context.data.location.provider.list()?.map((entry) => ({
          id: entry.id,
          name: entry.name,
        })),
    })

    props.note.show(names, labels)
  })

  // Leaving the composer must put the host line back exactly as it was.
  onCleanup(() => props.note.show(undefined))

  return null
}

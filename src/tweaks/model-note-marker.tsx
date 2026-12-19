import type { Context } from "@opencode/plugin/tui/context"
import { createEffect, onCleanup } from "solid-js"
import { autoSetting, autoTweak } from "./auto"
import { type ModelNote, modelNames } from "./model-note"
import type { SettingsStore } from "./settings"

/**
 * Drives the composer marker: it marks the model line only while Auto is on,
 * the conductor model is routed, and the active session really uses that model.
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
    const names = modelNames({
      route: () => context.ui.router.current(),
      session: (id) => {
        const info = context.data.session.get(id)
        if (!info) return undefined
        return {
          ...(info.agent ? { agent: info.agent } : {}),
          ...(info.model ? { model: info.model } : {}),
        }
      },
      agents: () =>
        context.data.location.agent.list()?.map((entry) => ({
          id: entry.id,
          name: entry.name,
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

    props.note.show(names)
  })

  // Leaving the composer must put the host line back exactly as it was.
  onCleanup(() => props.note.show(undefined))

  return null
}

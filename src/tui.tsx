import { Plugin } from "@opencode/plugin/tui"
import { RGBA, TextAttributes } from "@opentui/core"
import { Show } from "solid-js"
import { autoSetting, autoTweak } from "./tweaks/auto"
import { openAutoBenchDialog } from "./tweaks/auto-bench-dialog"
import { openAutoCalibrateDialog } from "./tweaks/auto-calibrate-dialog"
import { AutoRouteSync } from "./tweaks/auto-route-sync"
import { startAuto } from "./tweaks/auto-sync"
import { openAutoTraceDialog } from "./tweaks/auto-trace-dialog"
import { openTweaksMenu } from "./tweaks/menu"
import { startModelNote } from "./tweaks/model-note"
import { ModelNoteMarker } from "./tweaks/model-note-marker"
import { ModelPanel } from "./tweaks/model-panel"
import { portableSetting, portableTweak } from "./tweaks/portable"
import { openPortableDialog } from "./tweaks/portable-dialog"
import { startPortable } from "./tweaks/portable-sync"
import { progressSetting, progressTweak } from "./tweaks/progress"
import { ProgressStrip } from "./tweaks/progress-bar"
import { startProgress } from "./tweaks/progress-sync"
import { quotaSetting, quotaTweak } from "./tweaks/quota"
import { openQuotaDialog } from "./tweaks/quota-dialog"
import { QuotaPanel } from "./tweaks/quota-panel"
import { createSettingsStore } from "./tweaks/settings"
import { spendSetting, spendTweak } from "./tweaks/spend"
import { openSpendDialog } from "./tweaks/spend-dialog"
import { createTeamView, TEAM_PANEL, TeamDetail, TeamPanel } from "./tweaks/team-panel"
import { TeamRankingPage } from "./tweaks/team-ranking-page"
import { readTeam, teamFamily, teamRows } from "./tweaks/team-state"
import { createUsageInjector } from "./tweaks/usage-inject"
import { UsageInline, UsageStatus } from "./tweaks/usage-slots"

const SPEND_ENABLED = spendSetting("enabled")
const QUOTA_HISTORY = quotaSetting("history")
const PORTABLE_ENABLED = portableSetting("enabled")
const PROGRESS_ENABLED = progressSetting("enabled")

export default Plugin.define({
  id: "opencode-tweaks.tui",
  setup(context) {
    const store = createSettingsStore(context)
    const usage = createUsageInjector(context)
    const note = startModelNote(context, {
      italic: TextAttributes.ITALIC,
      darken: (color, factor) =>
        RGBA.fromValues(color.r * factor, color.g * factor, color.b * factor, color.a),
    })
    const portable = startPortable(context, store)
    const progress = startProgress(context, store)
    const auto = startAuto(context, store)
    const team = createTeamView(context)
    let dialogOpen = false

    // The ranking is a router page, like /stats: it takes the whole screen so
    // the variant ladder and the factor bars have room to explain themselves.
    const disposeRanking = context.ui.router.register({
      name: "auto-ranking",
      render: (input) => {
        const data = input.data ?? {}
        const role = typeof data.role === "string" ? data.role : "auto-worker"
        const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
        return (
          <TeamRankingPage
            context={context}
            role={role}
            {...(sessionID ? { sessionID } : {})}
            close={() =>
              context.ui.router.navigate(
                sessionID ? { type: "session", sessionID } : { type: "home" },
              )
            }
          />
        )
      },
    })

    // One claim for every sidebar module: the host puts a gap between claims,
    // and a hidden panel would otherwise leave an empty gap behind it.
    context.ui.slot({
      append: "sidebar.content",
      render: (input) => (
        <box flexDirection="column" gap={1}>
          <TeamPanel context={context} store={store} input={input} view={team} />
          <QuotaPanel
            context={context}
            store={store}
            sessionID={input.sessionID}
            canPrompt={() => !dialogOpen}
          />
          <ModelPanel context={context} input={input} store={store} />
        </box>
      ),
    })

    context.ui.slot({
      append: "session.panel",
      render: (input) => (
        <Show when={input.name === TEAM_PANEL}>
          <TeamDetail context={context} input={input} view={team} />
        </Show>
      ),
    })

    context.ui.slot({
      prepend: "session.composer.top",
      render: (input) => (
        <>
          <ModelNoteMarker context={context} store={store} note={note} />
          <AutoRouteSync context={context} auto={auto} />
          <ProgressStrip
            context={context}
            store={store}
            progress={progress}
            sessionID={input.sessionID}
          />
        </>
      ),
    })

    context.ui.slot({
      append: "session.composer.top",
      render: (input) => (
        <UsageInline context={context} input={input} store={store} injector={usage} />
      ),
    })

    context.ui.slot({
      after: "prompt.footer.status",
      render: (input) => (
        <UsageStatus context={context} input={input} store={store} injector={usage} />
      ),
    })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "opencode-tweaks.tweaks",
          title: "Tweaks",
          description: "Open the opencode-tweaks settings menu",
          group: "Tweaks",
          palette: true,
          slash: { name: "tweaks" },
          run: async () => {
            if (dialogOpen) return

            dialogOpen = true
            try {
              await openTweaksMenu(context, store, { portable, progress, auto })
            } catch (error) {
              context.ui.toast.show({
                variant: "error",
                title: "Tweaks",
                message: error instanceof Error ? error.message : String(error),
              })
            } finally {
              dialogOpen = false
            }
          },
        },
        {
          id: "opencode-tweaks.quota",
          title: "Quota history",
          description: "Open the daily quota report",
          group: "Tweaks",
          palette: true,
          slash: { name: "quota" },
          enabled: () => store.read(quotaTweak, QUOTA_HISTORY).value === true,
          run: async () => {
            if (dialogOpen) return

            dialogOpen = true
            try {
              await openQuotaDialog(context, store)
            } catch (error) {
              context.ui.toast.show({
                variant: "error",
                title: "Quota history",
                message: error instanceof Error ? error.message : String(error),
              })
            } finally {
              dialogOpen = false
            }
          },
        },
        {
          id: "opencode-tweaks.spend",
          title: "Spend",
          description: "Open the spending report for the last days",
          group: "Tweaks",
          palette: true,
          slash: { name: "spend" },
          enabled: () => store.read(spendTweak, SPEND_ENABLED).value === true,
          run: async () => {
            if (dialogOpen) return

            dialogOpen = true
            try {
              await openSpendDialog(context, store)
            } catch (error) {
              context.ui.toast.show({
                variant: "error",
                title: "Spend",
                message: error instanceof Error ? error.message : String(error),
              })
            } finally {
              dialogOpen = false
            }
          },
        },
        {
          id: "opencode-tweaks.progress",
          title: "Progress",
          description: "Track the current turn in the progress strip",
          group: "Tweaks",
          palette: true,
          slash: { name: "progress" },
          enabled: () => store.read(progressTweak, PROGRESS_ENABLED).value === true,
          run: () => progress.toggle(),
        },
        {
          id: "opencode-tweaks.auto",
          title: "Auto team",
          description: "Inspect the Auto subagents of this session",
          group: "Tweaks",
          palette: true,
          slash: { name: "auto", arguments: true },
          enabled: () => store.read(autoTweak, autoSetting("enabled")).value === true,
          run: (input) => {
            const argument = input?.trim() ?? ""
            if (argument === "benchmarks" || argument === "benchmarks refresh") {
              void openAutoBenchDialog(context, argument === "benchmarks refresh").catch(
                (error) => {
                  context.ui.toast.show({
                    variant: "error",
                    title: "Auto",
                    message: error instanceof Error ? error.message : String(error),
                  })
                },
              )
              return
            }

            if (argument === "trace") {
              void openAutoTraceDialog(context).catch((error) => {
                context.ui.toast.show({
                  variant: "error",
                  title: "Auto",
                  message: error instanceof Error ? error.message : String(error),
                })
              })
              return
            }

            if (input?.trim() === "calibrate") {
              void openAutoCalibrateDialog(context).catch((error) => {
                context.ui.toast.show({
                  variant: "error",
                  title: "Auto",
                  message: error instanceof Error ? error.message : String(error),
                })
              })
              return
            }

            const route = context.ui.router.current()
            if (route.type !== "session") {
              context.ui.toast.show({
                variant: "info",
                title: "Auto",
                message: "Open a session first.",
              })
              return
            }

            const rows = teamRows(
              teamFamily(readTeam(context.data.session.list()), route.sessionID, (id) =>
                context.data.session.status(id),
              ),
            )
            const first = rows.find((row) => row.status === "running") ?? rows[0]
            if (!first) {
              context.ui.toast.show({
                variant: "info",
                title: "Auto",
                message: "No Auto subagents in this session yet.",
              })
              return
            }

            team.open(first.id)
          },
        },
        {
          id: "opencode-tweaks.portable",
          title: "Portable conversations",
          description: "Store this conversation in the repository and reopen it on every PC",
          group: "Tweaks",
          palette: true,
          slash: { name: "portable" },
          enabled: () => store.read(portableTweak, PORTABLE_ENABLED).value === true,
          run: async () => {
            if (dialogOpen) return

            dialogOpen = true
            try {
              await openPortableDialog(context, portable)
            } catch (error) {
              context.ui.toast.show({
                variant: "error",
                title: "Portable",
                message: error instanceof Error ? error.message : String(error),
              })
            } finally {
              dialogOpen = false
            }
          },
        },
      ],
    }))

    return () => {
      disposeRanking()
      progress.dispose()
      portable.dispose()
      auto.dispose()
      usage.dispose()
      note.dispose()
    }
  },
})

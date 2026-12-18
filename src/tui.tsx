import { Plugin } from "@opencode/plugin/tui"
import { startAuto } from "./tweaks/auto-sync"
import { openTweaksMenu } from "./tweaks/menu"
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
    const portable = startPortable(context, store)
    const progress = startProgress(context, store)
    const auto = startAuto(context, store)
    let dialogOpen = false

    context.ui.slot({
      append: "sidebar.content",
      render: (input) => (
        <QuotaPanel
          context={context}
          store={store}
          sessionID={input.sessionID}
          canPrompt={() => !dialogOpen}
        />
      ),
    })

    context.ui.slot({
      append: "sidebar.content",
      render: (input) => <ModelPanel context={context} input={input} store={store} />,
    })

    context.ui.slot({
      prepend: "session.composer.top",
      render: (input) => (
        <ProgressStrip
          context={context}
          store={store}
          progress={progress}
          sessionID={input.sessionID}
        />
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
      progress.dispose()
      portable.dispose()
      auto.dispose()
      usage.dispose()
    }
  },
})

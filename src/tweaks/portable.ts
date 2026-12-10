import { defineTweak, type TweakSetting } from "./types"

/**
 * A portable conversation is one binary file in the workspace, kept in the
 * repository so another PC can import it. The portable session is a copy of a
 * local conversation; removing the file stops the sync.
 */
export const portableTweak = defineTweak({
  id: "portable",
  title: "Portable",
  description: "Carry conversations with the workspace and reopen them as tabs on every PC.",
  section: "Sessions",
  settings: [
    {
      id: "enabled",
      title: "Enabled",
      description: "Show /portable and sync portable conversation files.",
      category: "General",
      kind: "boolean",
      default: true,
    },
    {
      id: "startup",
      title: "Startup sync",
      description:
        "Import portable conversations that are missing on this PC, update copies whose file moved on, and export local changes when the TUI starts.",
      category: "General",
      kind: "boolean",
      default: true,
    },
    {
      id: "auto",
      title: "Auto export",
      description:
        "Rewrite a portable conversation's file whenever a turn stops, including errors and interruptions, so the repository copy follows the conversation.",
      category: "General",
      kind: "boolean",
      default: true,
    },
    {
      id: "autoUpdate",
      title: "Auto update",
      description:
        "When the repository file is newer than this PC's copy, replace the local copy automatically when the conversation opens. A recovery file is written first.",
      category: "General",
      kind: "boolean",
      default: true,
    },
    {
      id: "sinceSummary",
      title: "Since last summary",
      description:
        "Save only the last completed summary and the messages it keeps verbatim. Older history stays on this PC and is left out of the portable file.",
      category: "Export",
      kind: "boolean",
      default: true,
    },
    {
      id: "anonymize",
      title: "Anonymize paths",
      description:
        "Replace the workspace and home directories in exports with <workspace> and ~. Prompt text stays as written.",
      category: "Export",
      kind: "boolean",
      default: true,
    },
    {
      id: "keepUnlocked",
      title: "Keep unlocked",
      description:
        "Keep an unlocked portable conversation in memory until this OpenCode window closes. With Remember password, it can also survive a restart.",
      category: "Security",
      kind: "boolean",
      default: true,
    },
    {
      id: "vault",
      title: "Remember password",
      description:
        "Store portable passwords in the Windows Credential Manager so Auto export and Auto update work after a restart. The repository never holds them.",
      category: "Security",
      kind: "boolean",
      default: true,
    },
    {
      id: "marker",
      title: "Title marker",
      description:
        "Prefix portable conversation titles with a diamond so they stand out in tabs and lists.",
      category: "Display",
      kind: "boolean",
      default: true,
    },
    {
      id: "tabs",
      title: "Keep in tabs",
      description:
        "Open portable conversations as tabs and keep them in front of the other tabs. Requires session tabs.",
      category: "Display",
      kind: "boolean",
      default: true,
    },
  ],
})

/** One setting of the portable tweak, for the command and the sync. */
export function portableSetting(id: string): TweakSetting {
  const found = portableTweak.settings.find((item) => item.id === id)
  if (!found) throw new Error(`Portable setting "${id}" is missing`)
  return found
}

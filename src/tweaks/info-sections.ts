export type InfoSectionID = "project" | "progress" | "portable" | "tweaks" | "prompt"

export interface InfoSection {
  readonly id: InfoSectionID
  readonly title: string
  readonly description: string
}

/** Read-only groups shown under the Info category at the bottom of `/tweaks`. */
export const infoSections: readonly InfoSection[] = [
  {
    id: "project",
    title: "Project",
    description: "Workspace, branch, sessions, tokens, cost, and last activity.",
  },
  {
    id: "progress",
    title: "Progress",
    description: "Bars shown, plans read, completed turns, commands, tracked time, and last bar.",
  },
  {
    id: "portable",
    title: "Portable",
    description: "Portable files, locks, invalid files, size, and directory.",
  },
  {
    id: "tweaks",
    title: "Tweaks",
    description: "How many tweaks are enabled in this workspace.",
  },
  {
    id: "prompt",
    title: "Prompt cost",
    description: "Prompt tokens added by the enabled tweaks.",
  },
]

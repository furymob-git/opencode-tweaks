import type { Context, DialogSelectOption } from "@opencode/plugin/tui/context"
import { errorText } from "../quota/format"
import type { PortableController, PortableRow, PortableScanView } from "./portable-sync"

/**
 * `/portable` uses the host's own select dialog, the same component as the
 * session list, so the rows, search, and keyboard behavior match OpenCode.
 */
export async function openPortableDialog(
  context: Context,
  portable: PortableController,
): Promise<void> {
  const synced = await portable.sync()
  if (synced.errors.length > 0) {
    toast(context, "warning", synced.errors[0] ?? "A portable conversation could not be synced")
  } else if (synced.conflicts > 0) {
    toast(context, "info", "Some portable conversations need attention. Select one to resolve it.")
  }

  let scan = synced.scan
  let last: string | undefined

  while (true) {
    const value = await context.ui.dialog.select({
      title: "Portable conversations",
      placeholder: "Search conversations",
      options: buildOptions(context, scan, currentSession(context)),
      current: last,
    })
    if (value === undefined) return

    last = value
    try {
      const outcome = await activate(context, portable, scan, value)
      if (outcome === "close") return
    } catch (error) {
      toast(context, "error", errorText(error))
    }

    scan = await portable.scan()
  }
}

function buildOptions(
  context: Context,
  scan: PortableScanView,
  current: string | undefined,
): DialogSelectOption<string>[] {
  const options: DialogSelectOption<string>[] = []
  const currentRow = current ? scan.rows.find((row) => row.entry.sessionID === current) : undefined

  if (current) {
    const session = context.data.session.get(current)
    options.push({
      title: session?.title?.trim() || "This conversation",
      value: `current:${current}`,
      category: "This conversation",
      footer: currentRow ? "stop syncing" : "make portable",
      description: currentRow
        ? descriptionFor(currentRow, current)
        : "Store this conversation in the repository so every PC can reopen it.",
    })
  }

  for (const row of scan.rows) {
    options.push({
      title: row.entry.title,
      value: `entry:${row.entry.sessionID}`,
      category: "Pinned",
      footer: footerFor(row),
      description: descriptionFor(row, current),
    })
  }

  if (options.length === 0) {
    options.push({
      title: "No portable conversations yet",
      value: "none",
      category: "Pinned",
      disabled: true,
      description: "Run /portable in a conversation to add it.",
    })
  }

  return options
}

function footerFor(row: PortableRow): string {
  switch (row.status) {
    case "invalid":
      return "broken"
    case "import":
      return "pull"
    case "in-sync":
      return "synced"
    case "push":
      return "push"
    case "pull":
      return "update"
    case "conflict":
    case "stale-file":
    case "stale-local":
      return "conflict"
  }
}

function descriptionFor(row: PortableRow, current?: string): string {
  if (row.status === "invalid") {
    return row.entry.error ?? "The repository file is not valid"
  }

  const updated = updatedLabel(row.entry.updatedAt)
  const detail =
    row.status === "import"
      ? "Not on this PC"
      : row.status === "in-sync"
        ? "In sync with the repository"
        : row.status === "push"
          ? "This PC has newer changes"
          : row.status === "pull"
            ? "The repository has a newer version"
            : "Both sides changed; resolve the conflict"

  const locked =
    row.entry.sessionID === current &&
    (row.status === "pull" ||
      row.status === "conflict" ||
      row.status === "stale-file" ||
      row.status === "stale-local")
  const hint = locked ? " Open another conversation to replace it." : ""

  return `${updated ? `${updated}. ` : ""}${detail}${hint}`
}

function updatedLabel(updatedAt: number): string | undefined {
  if (!updatedAt) return undefined
  return `Updated ${new Date(updatedAt).toLocaleDateString()}`
}

async function activate(
  context: Context,
  portable: PortableController,
  scan: PortableScanView,
  value: string,
): Promise<"continue" | "close"> {
  if (value.startsWith("current:")) {
    const id = value.slice("current:".length)
    const row = scan.rows.find((item) => item.entry.sessionID === id)
    if (row) {
      const stop = await context.ui.dialog.confirm({
        title: "Stop syncing?",
        message: "The repository file is removed. The conversation stays on this PC.",
        label: { confirm: "Stop syncing", cancel: "Keep" },
      })
      if (!stop) return "continue"

      await portable.unmake(row)
      toast(context, "success", "This conversation is no longer portable.")
      return "continue"
    }

    const result = await portable.make(id)
    toast(context, "success", result.warning ?? "This conversation is now portable.")
    return "continue"
  }

  if (!value.startsWith("entry:")) return "continue"
  const id = value.slice("entry:".length)
  const row = scan.rows.find((item) => item.entry.sessionID === id)
  if (!row) return "continue"

  if (row.status === "invalid") {
    await context.ui.dialog.alert({
      title: "Portable file",
      message: row.entry.error ?? "The repository file is not valid.",
    })
    return "continue"
  }

  if (row.status === "import") {
    await portable.importEntry(row)
    portable.open(id)
    return "close"
  }

  if (row.status === "in-sync") {
    portable.open(id)
    return "close"
  }

  if (row.status === "push") {
    await portable.push(row)
    toast(context, "success", "The repository file was updated.")
    portable.open(id)
    return "close"
  }

  if (row.status === "pull") {
    const take = await context.ui.dialog.confirm({
      title: "Take the repository version?",
      message: "This replaces the local copy of this conversation.",
      label: { confirm: "Replace", cancel: "Keep local" },
    })
    if (!take) return "continue"

    await portable.pull(row)
    toast(context, "success", "The conversation was replaced with the repository version.")
    portable.open(id)
    return "close"
  }

  await resolve(context, portable, row)
  return "continue"
}

async function resolve(
  context: Context,
  portable: PortableController,
  row: PortableRow,
): Promise<void> {
  const value = await context.ui.dialog.select({
    title: "Resolve portable conflict",
    options: [
      {
        title: "Keep local",
        value: "local",
        footer: "overwrite",
        description: "Overwrite the repository file with this PC's conversation.",
      },
      {
        title: "Take repository",
        value: "repo",
        footer: "replace",
        description: "Replace this PC's conversation with the repository file.",
      },
      {
        title: "Keep both",
        value: "both",
        footer: "copy",
        description: "Copy this PC's conversation, then take the repository file.",
      },
    ],
  })

  if (value === "local") {
    await portable.push(row, true)
    toast(context, "success", "The repository file now matches this PC.")
    return
  }

  if (value === "repo") {
    const take = await context.ui.dialog.confirm({
      title: "Take the repository version?",
      message: "This replaces the local copy of this conversation.",
      label: { confirm: "Replace", cancel: "Cancel" },
    })
    if (!take) return

    await portable.pull(row)
    toast(context, "success", "The conversation was replaced with the repository version.")
    return
  }

  if (value === "both") {
    const result = await portable.keepBoth(row)
    toast(context, "success", result.warning ?? "Both versions were kept.")
  }
}

function currentSession(context: Context): string | undefined {
  const route = context.ui.router.current()
  return route.type === "session" ? route.sessionID : undefined
}

function toast(
  context: Context,
  variant: "info" | "success" | "warning" | "error",
  message: string,
): void {
  context.ui.toast.show({ variant, title: "Portable", message })
}

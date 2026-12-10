import type { Context, DialogSelectOption } from "@opencode/plugin/tui/context"
import { errorText } from "../quota/format"
import { askPassword } from "./password-dialog"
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
      options: buildOptions(context, portable, scan, currentSession(context)),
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
  portable: PortableController,
  scan: PortableScanView,
  current: string | undefined,
): DialogSelectOption<string>[] {
  const options: DialogSelectOption<string>[] = []
  const currentRow = current ? scan.rows.find((row) => row.entry.sessionID === current) : undefined

  if (current) {
    const session = context.data.session.get(current)
    const copy = portable.copyOf(current)
    options.push({
      title: session?.title?.trim() || "This conversation",
      value: `current:${current}`,
      category: "This conversation",
      footer: currentRow
        ? currentRow.entry.locked && !portable.isUnlocked(current)
          ? "locked"
          : "manage"
        : copy
          ? "open copy"
          : "make portable",
    })
  }

  for (const row of scan.rows) {
    // The open conversation already has its own row above.
    if (row.entry.sessionID === current) continue

    const unlocked = portable.isUnlocked(row.entry.sessionID)
    // A cached password means this TUI can show the real title even though the
    // scan could not decrypt the file. Locked files still hide it.
    const local = unlocked ? context.data.session.get(row.entry.sessionID) : undefined
    options.push({
      title: local?.title?.trim() || row.entry.title,
      value: `entry:${row.entry.sessionID}`,
      category: "Pinned",
      footer: footerFor(row, unlocked),
    })
  }

  if (options.length === 0) {
    options.push({
      title: "No portable conversations yet",
      value: "none",
      category: "Pinned",
      disabled: true,
    })
  }

  return options
}

function footerFor(row: PortableRow, unlocked: boolean): string {
  if (row.entry.locked && !unlocked) return "locked"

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
      return manage(context, portable, row)
    }

    // The local conversation stays when it becomes portable. Running
    // `/portable` on it again opens its copy instead of forking a second one.
    const copy = portable.copyOf(id)
    if (copy) {
      const copyRow = scan.rows.find((item) => item.entry.sessionID === copy)
      if (!context.data.session.get(copy)) {
        await context.data.session.sync(copy).catch(() => {})
      }
      if (!context.data.session.get(copy) && copyRow) {
        if (copyRow.status === "invalid") {
          await context.ui.dialog.alert({
            title: "Portable file",
            message: copyRow.entry.error ?? "The portable file is not valid.",
          })
          return "continue"
        }
        const copyPassword = await ensureUnlocked(context, portable, copyRow)
        if (copyRow.entry.locked && !portable.isUnlocked(copy) && copyPassword === undefined) {
          return "continue"
        }
        await portable.importEntry(copyRow, copyPassword)
      }
      portable.open(copy)
      toast(context, "info", "This conversation already has a portable copy.")
      return "close"
    }

    const protect = await context.ui.dialog.confirm({
      title: "Set a portable password?",
      message:
        "This conversation will be stored as a portable file. Set a password now, or ignore to keep the file readable by anyone with repository access.",
      label: { confirm: "Set password", cancel: "Ignore" },
    })
    if (protect === undefined) return "continue"

    let password: string | undefined
    if (protect) {
      password = await askNewPassword(context)
      if (!password) {
        toast(context, "info", "No file was written. Run /portable again to retry.")
        return "continue"
      }
    }

    const result = await portable.make(id, password)
    toast(
      context,
      "success",
      result.warning ??
        (password
          ? "This conversation now has a portable copy, encrypted."
          : "This conversation now has a portable copy."),
    )
    return "close"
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

  const password = await ensureUnlocked(context, portable, row)
  if (row.entry.locked && !portable.isUnlocked(id) && password === undefined) return "continue"

  if (row.status === "import") {
    await portable.importEntry(row, password)
    portable.open(id)
    return "close"
  }

  if (row.status === "in-sync") {
    portable.open(id)
    return "close"
  }

  if (row.status === "push") {
    await portable.push(row, false, password)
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

    await portable.pull(row, password)
    toast(context, "success", "The conversation was replaced with the repository version.")
    portable.open(id)
    return "close"
  }

  await resolve(context, portable, row, password)
  return "continue"
}

/**
 * The current conversation has its own screen, so password and sync actions
 * never sit in the conversation list as rows that are not conversations.
 */
async function manage(
  context: Context,
  portable: PortableController,
  initial: PortableRow,
): Promise<"continue" | "close"> {
  if (initial.status === "invalid") {
    await context.ui.dialog.alert({
      title: "Portable file",
      message: initial.entry.error ?? "The portable file is not valid.",
    })
    return "continue"
  }

  let row = initial
  const id = row.entry.sessionID
  let locked = row.entry.locked === true
  const remembersPassword = portable.remembersPassword()

  while (true) {
    const unlocked = portable.isUnlocked(id)
    const hasLocal = await portable.hasLocal(row)
    const action = await context.ui.dialog.select({
      title: "Manage this conversation",
      options: [
        // Lock and Unlock only mean something when the password can stay cached.
        ...(locked && remembersPassword
          ? [
              unlocked
                ? {
                    title: "Lock",
                    value: "lock",
                    category: "Password",
                    footer: "forget",
                    description: "Forget it in this window and in the vault.",
                  }
                : {
                    title: "Unlock",
                    value: "unlock",
                    category: "Password",
                    footer: "enter",
                    description: "Enter the password once.",
                  },
            ]
          : []),
        {
          title: locked ? "Change password" : "Set password",
          value: "password",
          category: "Password",
          footer: "lock",
          description: locked ? "Replace the file password." : "Encrypt this file.",
        },
        ...(locked
          ? [
              {
                title: "Remove password",
                value: "nopassword",
                category: "Password",
                footer: "decrypt",
                description: "Remove the encryption.",
              },
            ]
          : []),
        {
          title: "Save now",
          value: "save",
          category: "Sync",
          footer: "write",
          description: "Rewrite the repository file.",
        },
        {
          title: hasLocal ? "Make local again" : "Delete portable copy",
          value: "local",
          category: "Sync",
          footer: hasLocal ? "local" : "delete",
          description: hasLocal
            ? "Replace the local conversation with this one, then delete this copy."
            : "Delete this copy. A recovery file is written first.",
        },
        ...(hasLocal
          ? []
          : [
              {
                title: "Keep a local copy",
                value: "localcopy",
                category: "Sync",
                footer: "copy",
                description: "Fork this conversation into a local copy before deleting it.",
              },
            ]),
        {
          title: "Stop syncing",
          value: "stop",
          category: "Sync",
          footer: "remove",
          description: "Delete the file. Keep this conversation as local.",
        },
      ],
    })
    if (action === undefined) return "continue"

    if (action === "save") {
      const password = await ensureUnlocked(context, portable, row, locked)
      if (locked && !portable.isUnlocked(id) && password === undefined) continue

      const result = await portable.push(row, false, password)
      toast(context, "success", result.warning ?? "The repository file was updated.")
      return "continue"
    }

    if (action === "unlock") {
      const password = await ensureUnlocked(context, portable, row, locked)
      if (password !== undefined) {
        toast(context, "success", "The portable file is unlocked.")
      }
      continue
    }

    if (action === "lock") {
      // Explicit, so it forgets the password even when Keep unlocked is on.
      portable.forget(id)
      toast(context, "info", "The password is forgotten for this OpenCode window and the vault.")
      continue
    }

    if (action === "localcopy") {
      const result = await portable.keepLocal(row)
      if (result.sessionID) row = { ...row, originID: result.sessionID }
      toast(context, "success", result.warning ?? "A local copy is now in the session list.")
      continue
    }

    if (action === "local") {
      const take = await context.ui.dialog.confirm({
        title: hasLocal ? "Make local again?" : "Delete portable copy?",
        message: hasLocal
          ? "The local conversation is replaced by this copy. The portable file and this tab are removed."
          : "This portable copy is deleted and its tab is closed. A recovery file is written first.",
        label: { confirm: hasLocal ? "Make local" : "Delete", cancel: "Cancel" },
      })
      if (!take) continue

      const result = await portable.makeLocal(row)
      toast(
        context,
        result.warning ? "warning" : "success",
        result.warning ?? "The conversation is local again.",
      )
      return "close"
    }

    if (action === "stop") {
      const stop = await context.ui.dialog.confirm({
        title: "Stop syncing?",
        message:
          "The repository file is removed. This conversation stays on this PC as a local one.",
        label: { confirm: "Stop syncing", cancel: "Keep" },
      })
      if (!stop) continue

      const result = await portable.unmake(row)
      toast(context, "success", result.warning ?? "This conversation is no longer portable.")
      return "continue"
    }

    const current = await ensureUnlocked(context, portable, row, locked)
    if (locked && !portable.isUnlocked(id) && current === undefined) continue

    if (action === "password") {
      const next = await askNewPassword(context)
      if (!next) continue

      await portable.rekey(id, current, next)
      locked = true
      toast(context, "success", "The portable file now requires this password.")
      continue
    }

    await portable.rekey(id, current, undefined)
    locked = false
    toast(context, "success", "The portable file is no longer encrypted.")
  }
}

async function resolve(
  context: Context,
  portable: PortableController,
  row: PortableRow,
  password: string | undefined,
): Promise<void> {
  const value = await context.ui.dialog.select({
    title: "Resolve portable conflict",
    options: [
      {
        title: "Keep local",
        value: "local",
        footer: "overwrite",
        description: "Overwrite the repository file.",
      },
      {
        title: "Take repository",
        value: "repo",
        footer: "replace",
        description: "Replace this PC's copy.",
      },
      {
        title: "Keep both",
        value: "both",
        footer: "copy",
        description: "Copy this PC, then take the file.",
      },
    ],
  })

  if (value === "local") {
    await portable.push(row, true, password)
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

    await portable.pull(row, password)
    toast(context, "success", "The conversation was replaced with the repository version.")
    return
  }

  if (value === "both") {
    const result = await portable.keepBoth(row, password)
    toast(context, "success", result.warning ?? "Both versions were kept.")
  }
}

function currentSession(context: Context): string | undefined {
  const route = context.ui.router.current()
  return route.type === "session" ? route.sessionID : undefined
}

/** Returns an explicit password when the file is locked and no password is cached. */
async function ensureUnlocked(
  context: Context,
  portable: PortableController,
  row: PortableRow,
  locked = row.entry.locked === true,
): Promise<string | undefined> {
  const id = row.entry.sessionID
  if (!locked) return undefined

  // A password stored by this PC is used without a prompt, including after a
  // restart when the Windows vault is on.
  const known = await portable.password(row)
  if (known) return known
  if (portable.isUnlocked(id)) return undefined

  const password = await askPassword(context, {
    title: "Unlock portable conversation",
    description: "Enter its password. It stays available until you lock it.",
  })
  if (!password) return undefined

  if (!(await portable.unlock(id, password))) {
    toast(context, "error", "Wrong password or damaged portable file.")
    return undefined
  }
  return password
}

async function askNewPassword(context: Context): Promise<string | undefined> {
  return askPassword(context, {
    title: "Set portable password",
    description: "At least 12 characters. No recovery if lost.",
    confirm: true,
    confirmTitle: "Confirm portable password",
    confirmDescription: "Enter the same password again.",
  })
}

function toast(
  context: Context,
  variant: "info" | "success" | "warning" | "error",
  message: string,
): void {
  context.ui.toast.show({ variant, title: "Portable", message })
}

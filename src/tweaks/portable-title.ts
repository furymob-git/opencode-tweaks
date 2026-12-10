/**
 * The marker is local decoration, not part of the conversation title. Tabs and
 * session lists read the session title, so the title carries the marker while
 * it is on this PC. Exports strip it again, which keeps the portable file free
 * of a setting that can differ between machines.
 */
export const PORTABLE_TITLE_MARK = "◆"

const PREFIX = `${PORTABLE_TITLE_MARK} `

/** Adds the marker unless the title is empty or already starts with it. */
export function markPortableTitle(title: string | undefined): string | undefined {
  if (!title?.trim()) return undefined
  return title.startsWith(PREFIX) ? title : `${PREFIX}${title}`
}

/** Removes one marker prefix and leaves every other title unchanged. */
export function unmarkPortableTitle(title: string | undefined): string | undefined {
  if (!title?.trim()) return undefined
  if (!title.startsWith(PREFIX)) return title
  const rest = title.slice(PREFIX.length)
  return rest.trim() ? rest : undefined
}

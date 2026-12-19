import type { Context } from "@opencode/plugin/tui/context"
import { createEffect } from "solid-js"
import type { AutoController } from "./auto-sync"

/**
 * Re-sends the Auto settings whenever the active session changes. The server
 * instance that matters is the one serving that session, and the composer's
 * agent list must know about Auto before the first message, not after it.
 */
export function AutoRouteSync(props: { readonly context: Context; readonly auto: AutoController }) {
  let last: string | undefined

  createEffect(() => {
    const route = props.context.ui.router.current()
    const key = route.type === "session" ? route.sessionID : route.type
    if (key === last) return
    last = key
    void props.auto.configure()
  })

  return null
}

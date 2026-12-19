import { type HostText, hostTexts } from "./usage-inject"

/**
 * The host draws the composer's `agent · model · provider · effort` line itself
 * and publishes no slot inside it. Like the usage injector, this module is a
 * deliberate exception: it only sets the italic bit on the line's spans and
 * restores the exact previous attributes, so it can never change or remove the
 * text the host wrote.
 *
 * It runs only when the active session uses the Auto conductor with the routed
 * model: a `/model` override is not marked as automatic.
 */

/** One child text span of a host line, mutable through its attributes. */
export interface StyledNode {
  readonly children?: (string | StyledNode)[]
  attributes?: number
}

function childrenOf(node: StyledNode): readonly (string | StyledNode)[] {
  const text = node as { getTextChildren?: () => readonly unknown[] }
  if (typeof text.getTextChildren === "function") {
    return text.getTextChildren() as (string | StyledNode)[]
  }
  return node.children ?? []
}

function isSpan(value: unknown): value is StyledNode {
  const node = value as Partial<StyledNode> | null
  return !!node && typeof node === "object" && Array.isArray(childrenOf(node as StyledNode))
}

/** The line's text children, in order. */
function spansOf(text: HostText): StyledNode[] {
  return text.getTextChildren().filter(isSpan)
}

export interface ModelLine {
  readonly text: HostText
  /** Every span after the agent name: model, provider and effort. */
  readonly body: readonly StyledNode[]
}

/**
 * The composer line for one of the prefixes, last in tree order. Message
 * footers carry a throughput or ttft figure, so they are skipped: the composer
 * line is the only one without them.
 */
export function findModelLine(
  root: { getChildren(): readonly unknown[] },
  prefixes: readonly string[],
): ModelLine | undefined {
  if (prefixes.length === 0) return undefined

  let found: HostText | undefined
  for (const text of hostTexts(root)) {
    const plain = text.plainText
    if (/ tok\/s| ttft/.test(plain)) continue
    if (!prefixes.some((prefix) => plain.startsWith(prefix))) continue
    found = text
  }

  if (!found) return undefined
  const spans = spansOf(found)
  // The first span is the agent name; only the rest is marked.
  return { text: found, body: spans.slice(1) }
}

export interface ModelLineContext {
  readonly route: () => { readonly type: string; readonly sessionID?: string } | undefined
  readonly session: (
    id: string,
  ) => { readonly agent?: string; readonly model?: { providerID: string; id: string } } | undefined
  readonly agents: () =>
    | readonly { id: string; name: string; model?: { providerID: string; id: string } }[]
    | undefined
  readonly models: () =>
    | readonly { providerID: string; modelID: string; name: string }[]
    | undefined
}

/**
 * The prefixes to match for the active session, most precise first, or nothing
 * when the displayed model is not the Auto-routed one.
 */
export function modelLinePrefixes(context: ModelLineContext): string[] {
  const route = context.route()
  if (route?.type !== "session" || !route.sessionID) return []

  const session = context.session(route.sessionID)
  if (session?.agent !== "auto" || !session.model) return []

  const agent = context.agents()?.find((entry) => entry.id === "auto")
  if (!agent?.model) return []
  // A `/model` override wins in the host; do not call it automatic.
  if (agent.model.providerID !== session.model.providerID || agent.model.id !== session.model.id) {
    return []
  }

  const model = context
    .models()
    ?.find(
      (entry) =>
        entry.providerID === session.model?.providerID && entry.modelID === session.model?.id,
    )
  const full = `${agent.name} · ${model?.name ?? session.model.id}`
  return [full, `${agent.name} · `]
}

export interface ModelNoteOptions {
  /** The host's italic attribute bit. */
  readonly italic: number
  readonly intervalMs?: number
}

export interface ModelNote {
  /** Marks the line for these prefixes, or restores it when the list is empty. */
  show(prefixes: readonly string[]): void
  dispose(): void
}

/** Keeps the spans italic while the prefixes match, and puts them back after. */
export function startModelNote(
  context: { readonly renderer: { readonly root: { getChildren(): readonly unknown[] } } },
  options: ModelNoteOptions,
): ModelNote {
  const saved = new Map<StyledNode, number>()
  let prefixes: readonly string[] = []
  let timer: ReturnType<typeof setInterval> | undefined

  function restore(): void {
    for (const [node, value] of saved) {
      try {
        node.attributes = value
      } catch {
        // The host dropped the node; nothing left to restore.
      }
    }
    saved.clear()
  }

  function repair(): void {
    try {
      const found = findModelLine(context.renderer.root, prefixes)
      if (!found) {
        restore()
        return
      }

      // A rebuilt line has new spans; old ones are restored and forgotten.
      for (const [node, value] of [...saved]) {
        if (found.body.includes(node)) continue
        node.attributes = value
        saved.delete(node)
      }

      for (const node of found.body) {
        if (!saved.has(node)) saved.set(node, node.attributes ?? 0)
        node.attributes = (node.attributes ?? 0) | options.italic
      }
    } catch {
      restore()
    }
  }

  function start(): void {
    if (!timer) timer = setInterval(repair, options.intervalMs ?? 400)
  }

  function stop(): void {
    if (!timer) return
    clearInterval(timer)
    timer = undefined
  }

  return {
    show(next) {
      prefixes = next
      if (next.length === 0) {
        stop()
        restore()
        return
      }
      start()
      repair()
    },
    dispose() {
      prefixes = []
      stop()
      restore()
    },
  }
}

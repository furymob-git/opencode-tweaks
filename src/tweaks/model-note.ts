import { type HostText, hostTexts } from "./usage-inject"

/**
 * The host draws the composer's `agent · model · provider · effort` line itself
 * and publishes no slot inside it. Its structure, read from the shipped TUI, is
 * a container box holding the agent text next to a model box, which holds the
 * model, provider and variant as separate text nodes.
 *
 * Like the usage injector, this module is a deliberate exception: it only sets
 * the italic bit on those text nodes and restores their exact previous
 * attributes, so it can never change or remove what the host wrote.
 *
 * It marks only the Auto conductor with its routed model: a `/model` override
 * is not presented as automatic.
 */

/** A host text node, which may carry style attributes and a parent renderable. */
export interface StyledText extends HostText {
  attributes?: number
  readonly parent?: unknown
}

interface HostBranch {
  getChildren?(): readonly unknown[]
}

function childrenOf(value: unknown): readonly unknown[] {
  const branch = value as HostBranch | null
  if (!branch || typeof branch.getChildren !== "function") return []
  try {
    return branch.getChildren()
  } catch {
    return []
  }
}

function plainOf(value: unknown): string | undefined {
  const text = value as { plainText?: unknown } | null
  return typeof text?.plainText === "string" ? text.plainText : undefined
}

function parentOf(value: unknown): unknown {
  return (value as { parent?: unknown } | null)?.parent
}

export interface ModelNames {
  /** The composer's agent label, such as `Auto`. */
  readonly agent: string
  readonly model: string
  readonly provider?: string
  readonly variant?: string
}

export interface ModelTargets {
  readonly model: StyledText
  readonly provider?: StyledText
  readonly variant?: StyledText
}

function sameLabel(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

/**
 * The host truncates the model name when the row is narrow, so an exact match
 * is not enough. A truncated prefix still has to be long enough to be specific.
 */
function sameModel(plain: string, name: string): boolean {
  if (plain === name) return true
  const cut = plain.replace(/…$/, "").trim()
  return cut.length >= 8 && name.startsWith(cut)
}

/**
 * The model line's text nodes for these names, or undefined. It anchors on the
 * agent label and then requires the model text in a sibling box, so a model
 * picker or a transcript line that repeats the model name is not matched.
 */
export function findModelTargets(
  root: { getChildren(): readonly unknown[] },
  names: ModelNames,
): ModelTargets | undefined {
  for (const text of hostTexts(root)) {
    if (!sameLabel(text.plainText, names.agent)) continue

    const container = parentOf(text)
    for (const child of childrenOf(container)) {
      const siblings = childrenOf(child)
      if (siblings.length === 0) continue

      const model = siblings.find((entry) => {
        const plain = plainOf(entry)
        return plain !== undefined && sameModel(plain, names.model)
      }) as StyledText | undefined
      if (!model) continue

      const provider = names.provider
        ? (siblings.find((entry) => plainOf(entry) === names.provider) as StyledText | undefined)
        : undefined
      const variant = names.variant
        ? (siblings.find((entry) => plainOf(entry) === names.variant) as StyledText | undefined)
        : undefined

      return {
        model,
        ...(provider ? { provider } : {}),
        ...(variant ? { variant } : {}),
      }
    }
  }

  return undefined
}

export interface ModelLineContext {
  readonly route: () => { readonly type: string; readonly sessionID?: string } | undefined
  readonly session: (id: string) =>
    | {
        readonly agent?: string
        readonly model?: { providerID: string; id: string; variant?: string }
      }
    | undefined
  readonly agents: () =>
    | readonly { id: string; name: string; model?: { providerID: string; id: string } }[]
    | undefined
  readonly models: () => readonly { providerID: string; id: string; name: string }[] | undefined
  readonly providers: () => readonly { id: string; name: string }[] | undefined
}

/**
 * The names to match for the active session, or nothing when the displayed
 * model is not the Auto-routed one.
 */
export function modelNames(context: ModelLineContext): ModelNames | undefined {
  const route = context.route()
  if (route?.type !== "session" || !route.sessionID) return undefined

  const session = context.session(route.sessionID)
  if (session?.agent !== "auto" || !session.model) return undefined

  const agent = context.agents()?.find((entry) => entry.id === "auto")
  if (!agent?.model) return undefined
  // A `/model` override wins in the host; do not call it automatic.
  if (agent.model.providerID !== session.model.providerID || agent.model.id !== session.model.id) {
    return undefined
  }

  const model = context
    .models()
    ?.find(
      (entry) => entry.providerID === session.model?.providerID && entry.id === session.model?.id,
    )
  const provider = context.providers()?.find((entry) => entry.id === session.model?.providerID)

  return {
    agent: agent.name,
    model: model?.name ?? session.model.id,
    ...(provider ? { provider: provider.name } : {}),
    ...(session.model.variant ? { variant: session.model.variant } : {}),
  }
}

export interface ModelNoteOptions {
  /** The host's italic attribute bit. */
  readonly italic: number
  readonly intervalMs?: number
}

export interface ModelNote {
  /** Marks the line for these names, or restores it when they are missing. */
  show(names: ModelNames | undefined): void
  dispose(): void
}

/** Keeps the line italic while the names match, and puts it back after. */
export function startModelNote(
  context: { readonly renderer: { readonly root: { getChildren(): readonly unknown[] } } },
  options: ModelNoteOptions,
): ModelNote {
  const saved = new Map<StyledText, number>()
  let names: ModelNames | undefined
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
      const found = names ? findModelTargets(context.renderer.root, names) : undefined
      const targets = found
        ? [found.model, found.provider, found.variant].filter(
            (node): node is StyledText => node !== undefined,
          )
        : []

      // A rebuilt line has new nodes; the old ones are restored and forgotten.
      for (const [node, value] of [...saved]) {
        if (targets.includes(node)) continue
        node.attributes = value
        saved.delete(node)
      }

      for (const node of targets) {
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
      names = next
      if (!next) {
        stop()
        restore()
        return
      }
      start()
      repair()
    },
    dispose() {
      names = undefined
      stop()
      restore()
    },
  }
}

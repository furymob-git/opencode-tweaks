import { type HostText, hostTexts } from "./usage-inject"

/**
 * The host draws the composer's `agent · model · provider · effort` line itself
 * and publishes no slot inside it. Its structure, read from the shipped TUI
 * source (`PromptMetadataRow`), is a row holding the agent text next to a model
 * box, which holds the model, provider and variant as separate text nodes.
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
  readonly model: string
  readonly provider?: string
  readonly variant?: string
}

export interface ModelTargets {
  readonly model: StyledText
  readonly provider?: StyledText
  readonly variant?: StyledText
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

function sameLabel(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

/**
 * The model line's text nodes for these names, or undefined. The structure
 * itself (a box holding model and provider as separate texts) is already
 * specific to the composer, and the agent labels anchor it to the prompt row so
 * a model picker is not matched. A known variant pins it further.
 */
export function findModelTargets(
  root: { getChildren(): readonly unknown[] },
  names: ModelNames,
  labels: readonly string[] = [],
): ModelTargets | undefined {
  for (const text of hostTexts(root)) {
    const box = parentOf(text)
    const siblings = childrenOf(box)
    if (siblings.length === 0) continue

    const model = siblings.find((entry) => {
      const plain = plainOf(entry)
      return plain !== undefined && sameModel(plain, names.model)
    }) as StyledText | undefined
    if (!model) continue

    const provider = names.provider
      ? (siblings.find((entry) => plainOf(entry) === names.provider) as StyledText | undefined)
      : undefined
    if (names.provider && !provider) continue

    const variant = names.variant
      ? (siblings.find((entry) => plainOf(entry) === names.variant) as StyledText | undefined)
      : undefined
    if (names.variant && !variant) continue

    // The row around the model box holds the current agent's label, whichever
    // agent it is. Nothing else in the UI carries one next to a model.
    const row = parentOf(box)
    const anchored =
      labels.length === 0 ||
      childrenOf(row).some((entry) => {
        const plain = plainOf(entry)
        return plain !== undefined && labels.some((label) => sameLabel(plain, label))
      })
    if (!anchored) continue

    return {
      model,
      ...(provider ? { provider } : {}),
      ...(variant ? { variant } : {}),
    }
  }

  return undefined
}

export interface ModelLineContext {
  /** The composer's live model selection. */
  readonly model: () =>
    | { readonly providerID: string; readonly modelID: string; readonly variant?: string }
    | undefined
  readonly agents: () =>
    | readonly { id: string; model?: { providerID: string; id: string } }[]
    | undefined
  readonly models: () => readonly { providerID: string; id: string; name: string }[] | undefined
  readonly providers: () => readonly { id: string; name: string }[] | undefined
}

/**
 * The names to match for the composer's live selection, or nothing when it is
 * not the Auto-routed model. Reading the live selection makes a Shift+Tab or a
 * `/model` change show up at once, before the message is sent.
 */
export function modelNames(context: ModelLineContext): ModelNames | undefined {
  const live = context.model()
  if (!live) return undefined

  const agent = context.agents()?.find((entry) => entry.id === "auto")
  if (!agent?.model) return undefined
  if (agent.model.providerID !== live.providerID || agent.model.id !== live.modelID) {
    return undefined
  }

  const model = context
    .models()
    ?.find((entry) => entry.providerID === live.providerID && entry.id === live.modelID)
  const provider = context.providers()?.find((entry) => entry.id === live.providerID)

  return {
    model: model?.name ?? live.modelID,
    ...(provider ? { provider: provider.name } : {}),
    ...(live.variant ? { variant: live.variant } : {}),
  }
}

export interface ModelNoteOptions {
  /** The host's italic attribute bit. */
  readonly italic: number
  readonly intervalMs?: number
}

export interface ModelNote {
  /** Marks the line for these names, or restores it when they are missing. */
  show(names: ModelNames | undefined, labels?: readonly string[]): void
  dispose(): void
}

/** Keeps the line italic while the names match, and puts it back after. */
export function startModelNote(
  context: { readonly renderer: { readonly root: { getChildren(): readonly unknown[] } } },
  options: ModelNoteOptions,
): ModelNote {
  const saved = new Map<StyledText, number>()
  let names: ModelNames | undefined
  let labels: readonly string[] = []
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
      const found = names ? findModelTargets(context.renderer.root, names, labels) : undefined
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
    show(next, nextLabels = []) {
      names = next
      labels = nextLabels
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
      labels = []
      stop()
      restore()
    },
  }
}

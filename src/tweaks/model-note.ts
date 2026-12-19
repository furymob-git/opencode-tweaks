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

/** A host color, structurally the renderer's RGBA. */
export interface TextColor {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

/** A host text node, which may carry style attributes and a parent renderable. */
export interface StyledText extends HostText {
  attributes?: number
  fg?: TextColor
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

/**
 * The agent the composer is actually on. The host publishes no live agent
 * selection, so the rendered row is read: the agent label is a text sibling of
 * the model box, and that box is the only one holding several text nodes
 * (model, provider, effort). A stale session agent therefore cannot make Build
 * look like Auto.
 */
export function composerAgent(
  root: { getChildren(): readonly unknown[] },
  agents: readonly { id: string; name: string }[],
): string | undefined {
  if (agents.length === 0) return undefined

  for (const text of hostTexts(root)) {
    const plain = plainOf(text)?.trim()
    if (!plain) continue

    const agent = agents.find((entry) => sameLabel(plain, entry.id) || sameLabel(plain, entry.name))
    if (!agent) continue

    // The label may be the row's direct child or wrapped once.
    for (const row of [parentOf(text), parentOf(parentOf(text))]) {
      const modelBox = childrenOf(row).find(
        (child) => childrenOf(child).filter((entry) => plainOf(entry) !== undefined).length >= 2,
      )
      if (modelBox) return agent.id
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
  /** Builds a darker color of the same hue, keeping the alpha. */
  readonly darken?: (color: TextColor, factor: number) => TextColor
  /** How much of the original brightness is kept. Defaults to 0.65. */
  readonly dim?: number
  /** Fast repair window after a change, in milliseconds. */
  readonly settleMs?: number
  /** Steady repair interval, in milliseconds. */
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
  const savedAttributes = new Map<StyledText, number>()
  const savedColors = new Map<StyledText, { source: TextColor; applied: TextColor }>()
  let names: ModelNames | undefined
  let labels: readonly string[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let fastUntil = 0

  function restore(): void {
    for (const [node, value] of savedAttributes) {
      try {
        node.attributes = value
      } catch {
        // The host dropped the node; nothing left to restore.
      }
    }
    savedAttributes.clear()

    for (const [node, record] of savedColors) {
      try {
        node.fg = record.source
      } catch {
        // The host dropped the node; nothing left to restore.
      }
    }
    savedColors.clear()
  }

  function sameColor(left: TextColor | undefined, right: TextColor): boolean {
    if (!left) return false
    const near = (a: number, b: number) => Math.abs(a - b) < 0.002
    return (
      near(left.r, right.r) &&
      near(left.g, right.g) &&
      near(left.b, right.b) &&
      near(left.a, right.a)
    )
  }

  /**
   * Dims the node's current color unless it is already ours. The host re-applies
   * its own color on animation frames, so a fresh value is darkened again from
   * that value instead of compounding on our previous result.
   */
  function dimNode(node: StyledText): void {
    const factor = options.dim ?? 0.65
    if (!options.darken || factor >= 1) return

    const current = node.fg
    if (!current) return

    const record = savedColors.get(node)
    if (record) {
      if (sameColor(current, record.applied)) return
      // The host repainted: stay responsive until it settles again.
      settle()
    }

    const applied = options.darken(current, factor)
    node.fg = applied
    savedColors.set(node, { source: current, applied })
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
      for (const [node, value] of [...savedAttributes]) {
        if (targets.includes(node)) continue
        node.attributes = value
        savedAttributes.delete(node)
      }
      for (const node of [...savedColors.keys()]) {
        if (targets.includes(node)) continue
        const record = savedColors.get(node)
        if (record) node.fg = record.source
        savedColors.delete(node)
      }

      for (const node of targets) {
        if (!savedAttributes.has(node)) {
          savedAttributes.set(node, node.attributes ?? 0)
          // A rebuilt line: keep the fast loop going until it settles.
          settle()
        }
        node.attributes = (node.attributes ?? 0) | options.italic
        dimNode(node)
      }
    } catch {
      restore()
    }
  }

  function schedule(delay: number): void {
    timer = setTimeout(() => {
      timer = undefined
      repair()
      if (names) schedule(Date.now() < fastUntil ? 60 : (options.intervalMs ?? 150))
    }, delay)
  }

  function settle(): void {
    fastUntil = Date.now() + (options.settleMs ?? 1500)
  }

  /** Repairs at once, then quickly for a short window so a host rebuild is caught. */
  function wake(): void {
    if (timer) clearTimeout(timer)
    timer = undefined
    settle()
    repair()
    schedule(60)
  }

  function stop(): void {
    if (!timer) return
    clearTimeout(timer)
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
      wake()
    },
    dispose() {
      names = undefined
      labels = []
      stop()
      restore()
    },
  }
}

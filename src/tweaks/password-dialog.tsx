import type { Context } from "@opencode/plugin/tui/context"
import type { InputRenderable } from "@opentui/core"
import { TextAttributes } from "@opentui/core"
import { createMemo, createSignal, onMount, Show } from "solid-js"
import { MIN_PASSWORD_LENGTH } from "../portable/format"
import { passwordStrength } from "../portable/strength"
import { barParts } from "../quota/format"

export interface PasswordPrompt {
  readonly title: string
  readonly description?: string
  /** Ask for the same password twice, inside one dialog. */
  readonly confirm?: boolean
  readonly confirmTitle?: string
  readonly confirmDescription?: string
}

/** The same inset OpenCode's own prompts and `/settings` use. */
const DIALOG_INSET = 3
/** Enough cells for a long passphrase without crowding the bits label. */
const MASK_WIDTH = 46
const BAR_WIDTH = 18
const MASK = "•"

/**
 * A masked password prompt that follows the native prompt layout: a title row
 * with `esc`, one input line, and a footer with the submit key. The input itself
 * is transparent; a single overlay draws the bullets and the cursor, so the
 * field stays one line tall instead of showing a raw input and a second row.
 */
export async function askPassword(
  context: Context,
  prompt: PasswordPrompt,
): Promise<string | undefined> {
  return new Promise<string | undefined>((resolve) => {
    let settled = false
    const finish = (value: string | undefined) => {
      if (settled) return
      settled = true
      context.ui.dialog.clear()
      resolve(value)
    }

    context.ui.dialog.show(
      () => (
        <PasswordDialog
          context={context}
          title={prompt.title}
          description={prompt.description}
          confirm={prompt.confirm}
          confirmTitle={prompt.confirmTitle}
          confirmDescription={prompt.confirmDescription}
          onDone={finish}
        />
      ),
      () => finish(undefined),
    )
  })
}

function PasswordDialog(props: {
  readonly context: Context
  readonly title: string
  readonly description?: string
  readonly confirm?: boolean
  readonly confirmTitle?: string
  readonly confirmDescription?: string
  readonly onDone: (value: string | undefined) => void
}) {
  const theme = () => props.context.theme.surface("dialog")
  const blank = () => theme().background.base
  const [step, setStep] = createSignal<"password" | "confirm">("password")
  const [value, setValue] = createSignal("")
  const [first, setFirst] = createSignal("")
  const [cursor, setCursor] = createSignal(0)
  const [error, setError] = createSignal<string>()

  const confirming = () => props.confirm === true && step() === "confirm"
  const title = () => {
    if (confirming()) return props.confirmTitle ?? "Confirm password"
    return props.title
  }
  const description = () => {
    if (confirming()) return props.confirmDescription ?? "Enter the same password again."
    return props.description
  }
  // On the confirm step the meter keeps showing the password being confirmed,
  // so the dialog does not change height between the two steps.
  const strength = createMemo(() => passwordStrength(confirming() ? first() : value()))
  const bar = createMemo(() => barParts(strength().percent, BAR_WIDTH))
  // Feedback tokens stay vivid in every theme, unlike a hue step.
  const strengthColor = () => {
    if (strength().level === "very-weak" || strength().level === "weak") {
      return theme().text.feedback.error.base
    }
    if (strength().level === "fair") return theme().text.feedback.warning.base
    return theme().text.feedback.success.base
  }
  const mask = createMemo(() => maskParts(value(), cursor()))

  let input: InputRenderable | undefined

  function focus() {
    setTimeout(() => {
      if (input && !input.isDestroyed) input.focus()
    }, 1)
  }

  function submit() {
    if (confirming()) {
      if (value() !== first()) {
        setError("The passwords do not match.")
        return
      }
      props.onDone(first())
      return
    }

    const password = value()
    if (password.length === 0) {
      setError("Enter a password.")
      return
    }
    if (props.confirm && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (!props.confirm) {
      props.onDone(password)
      return
    }

    setFirst(password)
    setValue("")
    setCursor(0)
    setError(undefined)
    setStep("confirm")
    focus()
  }

  function back() {
    if (!confirming()) {
      props.onDone(undefined)
      return
    }

    setStep("password")
    setValue(first())
    setCursor(first().length)
    setFirst("")
    setError(undefined)
    focus()
  }

  onMount(() => {
    props.context.ui.dialog.set({ size: "medium" })
    focus()
  })

  props.context.keymap.layer(() => ({
    mode: "modal",
    priority: 10,
    commands: [
      {
        id: "opencode-tweaks.password.cancel",
        bind: "escape",
        run: () => back(),
      },
    ],
  }))

  return (
    <box
      flexDirection="column"
      gap={1}
      paddingLeft={DIALOG_INSET}
      paddingRight={DIALOG_INSET}
      paddingBottom={1}
    >
      <box flexDirection="row" justifyContent="space-between" gap={2}>
        <text attributes={TextAttributes.BOLD} fg={theme().text.base}>
          {title()}
        </text>
        <text flexShrink={0} fg={theme().text.muted} onMouseUp={back}>
          esc
        </text>
      </box>

      <box flexDirection="column" gap={1}>
        <Show when={description()}>
          <text fg={theme().text.muted} wrapMode="word">
            {description()}
          </text>
        </Show>

        <box height={1} position="relative">
          <input
            value={value()}
            onInput={(next) => {
              setValue(next)
              setError(undefined)
            }}
            onCursorChange={(event) => setCursor(event.visualColumn)}
            onSubmit={submit}
            showCursor={false}
            backgroundColor={blank()}
            focusedBackgroundColor={blank()}
            textColor={blank()}
            focusedTextColor={blank()}
            selectionBg={blank()}
            selectionFg={blank()}
            ref={(renderable) => {
              input = renderable
              focus()
            }}
          />
          <box position="absolute" left={0} top={0} width="100%" height={1} overflow="hidden">
            {value().length === 0 ? (
              <text fg={theme().text.muted}>
                {confirming() ? "Confirm password" : "Enter password"}
              </text>
            ) : (
              <text wrapMode="none">
                <span style={{ fg: theme().text.base }}>{mask().before}</span>
                <span style={{ fg: blank(), bg: theme().text.base }}>{mask().cursor}</span>
                <span style={{ fg: theme().text.base }}>{mask().after}</span>
              </text>
            )}
          </box>
        </box>

        <Show when={error()}>
          <text fg={theme().text.feedback.error.base} wrapMode="word">
            {error()}
          </text>
        </Show>

        <Show when={props.confirm === true && (value().length > 0 || confirming())}>
          <box flexDirection="row" gap={1}>
            <text width={11} flexShrink={0} fg={theme().text.muted}>
              Brute force
            </text>
            <text flexShrink={0}>
              <span style={{ fg: strengthColor() }}>{bar().filled}</span>
              <span style={{ fg: theme().text.muted }}>{bar().empty}</span>
            </text>
            <box flexGrow={1} justifyContent="flex-end">
              <text fg={strengthColor()}>
                {strength().label} - {strength().bits} bits
              </text>
            </box>
          </box>
        </Show>
      </box>

      <box flexDirection="row" gap={2}>
        <text onMouseUp={submit}>
          <span style={{ fg: theme().text.base }}>{confirming() ? "confirm" : "submit"}</span>
          <span style={{ fg: theme().text.muted }}> enter</span>
        </text>
        <Show when={confirming()}>
          <text onMouseUp={back}>
            <span style={{ fg: theme().text.base }}>back</span>
            <span style={{ fg: theme().text.muted }}> esc</span>
          </text>
        </Show>
      </box>
    </box>
  )
}

/**
 * A window of bullets around the cursor. Passwords can be longer than the
 * dialog, and the hidden input would otherwise scroll while the overlay stayed
 * at the beginning.
 */
function maskParts(
  value: string,
  cursor: number,
): { before: string; cursor: string; after: string } {
  const length = value.length
  const at = Math.max(0, Math.min(length, cursor))
  const start = Math.max(0, Math.min(length + 1 - MASK_WIDTH, at - Math.floor(MASK_WIDTH / 2)))
  const end = Math.min(length, start + MASK_WIDTH - 1)
  return {
    before: MASK.repeat(Math.max(0, at - start)),
    cursor: at < length ? MASK : " ",
    after: MASK.repeat(Math.max(0, end - at - (at < length ? 1 : 0))),
  }
}

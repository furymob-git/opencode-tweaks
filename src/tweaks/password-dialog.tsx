import type { Context } from "@opencode/plugin/tui/context"
import { createMemo, createSignal, Show } from "solid-js"
import { passwordStrength } from "../portable/strength"
import { barParts } from "../quota/format"

export interface PasswordPrompt {
  readonly title: string
  readonly description?: string
}

/**
 * A masked password prompt. The real input stays transparent and unfocused to
 * the eye; the visible row only ever shows one bullet per character.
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
  readonly onDone: (value: string | undefined) => void
}) {
  const theme = () => props.context.theme.surface("dialog")
  const [value, setValue] = createSignal("")
  const blank = () => theme().background.base
  const strength = createMemo(() => passwordStrength(value()))
  const bar = createMemo(() => barParts(strength().percent, 20))
  // The feedback tokens stay vivid in every theme, unlike a hue step.
  const strengthColor = () => {
    if (strength().level === "very-weak" || strength().level === "weak") {
      return theme().text.feedback.error.base
    }
    if (strength().level === "fair") return theme().text.feedback.warning.base
    return theme().text.feedback.success.base
  }

  function submit() {
    const password = value()
    if (password.length === 0) return
    props.onDone(password)
  }

  props.context.keymap.layer(() => ({
    mode: "modal",
    priority: 10,
    commands: [
      {
        id: "opencode-tweaks.password.cancel",
        bind: "escape",
        run: () => props.onDone(undefined),
      },
    ],
  }))

  return (
    <box flexDirection="column" padding={1} gap={1}>
      <text fg={theme().text.base}>{props.title}</text>
      {props.description ? <text fg={theme().text.muted}>{props.description}</text> : null}
      <box flexDirection="column">
        <input
          value={value()}
          onInput={setValue}
          onSubmit={submit}
          showCursor={false}
          backgroundColor={blank()}
          focusedBackgroundColor={blank()}
          textColor={blank()}
          focusedTextColor={blank()}
          cursorColor={blank()}
          ref={(renderable) => {
            setTimeout(() => {
              if (!renderable.isDestroyed) renderable.focus()
            }, 1)
          }}
        />
        <text fg={theme().text.base}>{value() ? "•".repeat(value().length) : " "}</text>
      </box>
      <Show when={value().length > 0}>
        <box flexDirection="column">
          <text fg={theme().text.muted}>Brute-force difficulty</text>
          <box flexDirection="row">
            <text fg={strengthColor()}>{bar().filled}</text>
            <text fg={theme().text.muted}>{bar().empty}</text>
            <text fg={strengthColor()}>
              {" "}
              {strength().label} - {strength().bits} bits
            </text>
          </box>
        </box>
      </Show>
      <text fg={theme().text.muted}>enter to confirm esc to cancel</text>
    </box>
  )
}

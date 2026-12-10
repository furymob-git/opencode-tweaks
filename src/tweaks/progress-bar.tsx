import type { Context } from "@opencode/plugin/tui/context"
import {
  type ColorInput,
  type OptimizedBuffer,
  parseColor,
  Renderable,
  type RenderableOptions,
  type RenderContext,
  RGBA,
} from "@opentui/core"
import { extend } from "@opentui/solid"
import { createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js"
import {
  FILL_DURATION,
  fillAt,
  fillCells,
  intensityAt,
  SWEEP_HEAD,
  SWEEP_TAIL,
  sweepFronts,
} from "../progress/animation"
import {
  activityLabel,
  COMPLETION_LINGER_MS,
  formatElapsed,
  type ProgressMode,
  planSummary,
  progressVisible,
  readPlan,
  turnStartedAt,
} from "../progress/plan"
import { progressSetting, progressTweak } from "./progress"
import type { ProgressController } from "./progress-sync"
import type { SettingsStore } from "./settings"

const BAR_FPS = 20
const SHIMMER_STRENGTH = 0.14
const INDETERMINATE_STRENGTH = 0.2
const FILL_GLYPH = "━"
const TRACK_GLYPH = "─"

type ProgressBarOptions = RenderableOptions<ProgressBarRenderable> & {
  fraction?: number
  active?: boolean
  indeterminate?: boolean
  complete?: boolean
  stopped?: boolean
  animations?: boolean
  fillColor?: ColorInput
  activeColor?: ColorInput
  trackColor?: ColorInput
  shimmerColor?: ColorInput
  successColor?: ColorInput
  errorColor?: ColorInput
  backgroundColor?: ColorInput
}

/**
 * A one-cell-tall progress line drawn from the same block characters as the
 * quota bars. The sweep is the geometry OpenCode uses for its tab pulse:
 * two soft fronts on the shared animation clock, only while this node is
 * visible. It is deliberately not a Solid re-render at 20 fps.
 */
export class ProgressBarRenderable extends Renderable {
  private _fraction: number
  private _displayed: number
  private _from: number
  private _fillClock = 0
  private _fillAnimating = false
  private _shimmerClock = 0
  private _active: boolean
  private _indeterminate: boolean
  private _complete: boolean
  private _stopped: boolean
  private _animations: boolean
  private _fillColor: RGBA
  private _activeColor: RGBA
  private _trackColor: RGBA
  private _shimmerColor: RGBA
  private _successColor: RGBA
  private _errorColor: RGBA
  private _background: RGBA
  private readonly _scratch = RGBA.fromInts(0, 0, 0)

  constructor(ctx: RenderContext, options: ProgressBarOptions = {}) {
    super(ctx, { ...options, height: 1 })

    this._fraction = clamp(options.fraction ?? 0)
    this._displayed = this._fraction
    this._from = this._displayed
    this._active = options.active ?? false
    this._indeterminate = options.indeterminate ?? false
    this._complete = options.complete ?? false
    this._stopped = options.stopped ?? false
    this._animations = options.animations ?? true

    this._fillColor = parseColor(options.fillColor ?? RGBA.defaultForeground())
    this._activeColor = parseColor(options.activeColor ?? this._fillColor)
    this._trackColor = parseColor(options.trackColor ?? this._fillColor)
    this._shimmerColor = parseColor(options.shimmerColor ?? this._fillColor)
    this._successColor = parseColor(options.successColor ?? this._fillColor)
    this._errorColor = parseColor(options.errorColor ?? this._fillColor)
    this._background = parseColor(options.backgroundColor ?? RGBA.defaultBackground())

    this.syncAnimation()
  }

  set fraction(value: number) {
    const next = clamp(value)
    if (next === this._fraction) return

    this._fraction = next
    this._from = this._displayed
    this._fillClock = 0
    this._fillAnimating = this._animations && Math.abs(next - this._displayed) > 0.001
    if (!this._animations) this._displayed = next
    this.changed()
  }

  set active(value: boolean) {
    if (value === this._active) return
    this._active = value
    if (value) this._shimmerClock = 0
    this.changed()
  }

  set indeterminate(value: boolean) {
    if (value === this._indeterminate) return
    this._indeterminate = value
    if (value) this._shimmerClock = 0
    this.changed()
  }

  set complete(value: boolean) {
    if (value === this._complete) return
    this._complete = value
    this.changed()
  }

  set stopped(value: boolean) {
    if (value === this._stopped) return
    this._stopped = value
    this.changed()
  }

  set animations(value: boolean) {
    if (value === this._animations) return
    this._animations = value
    if (!value) {
      this._displayed = this._fraction
      this._fillAnimating = false
      this._fillClock = 0
      this._shimmerClock = 0
    }
    this.changed()
  }

  set fillColor(value: ColorInput) {
    this.setColor("_fillColor", value)
  }

  set activeColor(value: ColorInput) {
    this.setColor("_activeColor", value)
  }

  set trackColor(value: ColorInput) {
    this.setColor("_trackColor", value)
  }

  set shimmerColor(value: ColorInput) {
    this.setColor("_shimmerColor", value)
  }

  set successColor(value: ColorInput) {
    this.setColor("_successColor", value)
  }

  set errorColor(value: ColorInput) {
    this.setColor("_errorColor", value)
  }

  set backgroundColor(value: ColorInput) {
    this.setColor("_background", value)
  }

  private setColor(
    field:
      | "_fillColor"
      | "_activeColor"
      | "_trackColor"
      | "_shimmerColor"
      | "_successColor"
      | "_errorColor"
      | "_background",
    value: ColorInput,
  ): void {
    const next = parseColor(value)
    if (this[field].equals(next)) return
    this[field] = next
    this.requestRender()
  }

  private changed(): void {
    this.syncAnimation()
    this.requestRender()
  }

  private syncAnimation(): void {
    const animating =
      this._animations && (this._active || this._indeterminate || this._fillAnimating)
    const fps = animating ? BAR_FPS : undefined
    if (this.animationFps !== fps) this.animationFps = fps
  }

  protected override onAnimationTick(deltaTime: number, _ticks: number, _time: number): void {
    if (this._fillAnimating) {
      this._fillClock += deltaTime
      const progress = Math.min(1, this._fillClock / FILL_DURATION)
      this._displayed = fillAt(this._from, this._fraction, this._fillClock)
      if (progress >= 1) {
        this._displayed = this._fraction
        this._fillAnimating = false
        this.syncAnimation()
      }
    }

    if (this._active || this._indeterminate) this._shimmerClock += deltaTime
    this.requestRender()
  }

  private blend(base: RGBA, overlay: RGBA, amount: number): RGBA {
    this._scratch.r = base.r + (overlay.r - base.r) * amount
    this._scratch.g = base.g + (overlay.g - base.g) * amount
    this._scratch.b = base.b + (overlay.b - base.b) * amount
    this._scratch.a = base.a + (overlay.a - base.a) * amount
    return this._scratch
  }

  protected override renderSelf(buffer: OptimizedBuffer, _deltaTime: number): void {
    if (!this.visible || this.isDestroyed) return

    const width = Math.floor(this.width)
    if (width <= 0) return

    const x = this.screenX
    const y = this.screenY
    const background = this._background

    if (this._indeterminate) {
      const fronts = sweepFronts(this._shimmerClock, width)
      for (let index = 0; index < width; index++) {
        const intensity = Math.max(
          intensityAt(index, fronts[0], SWEEP_HEAD, SWEEP_TAIL),
          intensityAt(index, fronts[1], SWEEP_HEAD, SWEEP_TAIL),
        )
        if (intensity <= 0.03) {
          buffer.setCell(x + index, y, TRACK_GLYPH, this._trackColor, background)
          continue
        }
        const color = this.blend(
          this._fillColor,
          this._shimmerColor,
          intensity * INDETERMINATE_STRENGTH,
        )
        buffer.setCell(x + index, y, FILL_GLYPH, color, background)
      }
      return
    }

    const filled = fillCells(this._displayed, width)
    const fronts =
      this._active && !this._complete && !this._stopped
        ? sweepFronts(this._shimmerClock, width)
        : undefined

    for (let index = 0; index < width; index++) {
      const onFill = index < filled
      let color = onFill
        ? this._complete
          ? this._successColor
          : this._stopped
            ? this._errorColor
            : this._fillColor
        : this._trackColor

      if (fronts) {
        const intensity = Math.max(
          intensityAt(index, fronts[0], SWEEP_HEAD, SWEEP_TAIL),
          intensityAt(index, fronts[1], SWEEP_HEAD, SWEEP_TAIL),
        )
        if (intensity > 0.01) {
          color = this.blend(color, this._shimmerColor, intensity * SHIMMER_STRENGTH)
        }
        if (onFill && this._active && index === filled - 1) color = this._activeColor
      }

      buffer.setCell(x + index, y, onFill ? FILL_GLYPH : TRACK_GLYPH, color, background)
    }
  }
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    progress_bar: typeof ProgressBarRenderable
  }
}

extend({ progress_bar: ProgressBarRenderable })

export function ProgressStrip(props: {
  readonly context: Context
  readonly store: SettingsStore
  readonly progress: ProgressController
  readonly sessionID: string
}) {
  const setting = (id: string) => props.store.read(progressTweak, progressSetting(id)).value
  const enabled = () => setting("enabled") === true
  const label = () => setting("label") === true
  const elapsed = () => setting("elapsed") === true
  const animate = () => setting("animate") === true
  const fallback = () => setting("fallback") === true
  const mode = (): ProgressMode => (setting("mode") === "auto" ? "auto" : "command")

  const messages = createMemo(() => props.context.data.session.message.list(props.sessionID) ?? [])
  const session = createMemo(() => props.context.data.session.get(props.sessionID))
  const running = () => props.context.data.session.status(props.sessionID) === "running"
  const startedAt = createMemo(() => turnStartedAt(session()?.time?.busy, messages()))
  const plan = createMemo(() =>
    readPlan({
      messages: messages(),
      startedAt: startedAt(),
      boundary: session()?.revert?.messageID,
    }),
  )
  const summary = createMemo(() => {
    const current = plan()
    return current ? planSummary(current) : undefined
  })

  const visible = createMemo(() =>
    progressVisible({
      enabled: enabled(),
      mode: mode(),
      running: running(),
      armed: props.progress.armed(props.sessionID),
      hasPlan: plan() !== undefined,
      fallback: fallback(),
    }),
  )

  const [linger, setLinger] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  let lingerTimer: ReturnType<typeof setTimeout> | undefined
  let wasRunning = false
  let wasShown = false
  let trackedStart: number | undefined
  let notedShown = false
  let notedPlan: string | undefined

  function clearLinger(): void {
    if (lingerTimer) {
      clearTimeout(lingerTimer)
      lingerTimer = undefined
    }
    setLinger(false)
  }

  const shown = () => enabled() && (visible() || linger())

  // The strip stays briefly after the turn ends, then disappears. The
  // controller keeps the arm for the same delay and clears it when this linger
  // ends, so a new turn starts clean without cutting the completion short.
  createEffect(() => {
    const runningNow = running()
    const visibleNow = visible()

    if (runningNow) {
      if (!wasRunning) {
        wasRunning = true
        wasShown = false
        trackedStart = undefined
      }
      if (visibleNow && !wasShown) {
        wasShown = true
        trackedStart = Date.now()
      }
      clearLinger()
      return
    }

    if (!wasRunning) return
    wasRunning = false
    if (!wasShown) return

    wasShown = false
    const tracked = trackedStart === undefined ? 0 : Date.now() - trackedStart
    trackedStart = undefined
    const current = untrack(() => summary())
    props.progress.noteEnd(tracked, current?.complete === true)

    // Without a plan there is nothing to finish, so the activity line simply
    // disappears instead of leaving an empty track behind.
    if (!current) return

    setLinger(true)
    if (lingerTimer) clearTimeout(lingerTimer)
    lingerTimer = setTimeout(() => {
      lingerTimer = undefined
      setLinger(false)
    }, COMPLETION_LINGER_MS)
  })

  // One shown/plan count per visible turn and per new plan, never per frame.
  createEffect(() => {
    const current = shown()
    if (current && !notedShown) {
      notedShown = true
      props.progress.noteShown()
    } else if (!current) {
      notedShown = false
    }
  })

  createEffect(() => {
    const id = plan()?.messageID
    if (!id || id === notedPlan) return
    notedPlan = id
    props.progress.notePlan()
  })

  createEffect(
    on(
      () => props.sessionID,
      () => {
        clearLinger()
        wasRunning = false
        wasShown = false
        trackedStart = undefined
        notedShown = false
        notedPlan = undefined
        setNow(Date.now())
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    if (!shown() || !running() || !elapsed()) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    onCleanup(() => clearInterval(timer))
  })

  onCleanup(() => {
    if (lingerTimer) clearTimeout(lingerTimer)
  })

  const failed = () => {
    const outcome = session()?.outcome
    return outcome === "failed" || outcome === "interrupted"
  }
  const fraction = () => summary()?.fraction ?? 0
  const indeterminate = () => plan() === undefined && running()
  const barActive = () => running() && summary()?.complete !== true && !linger()
  const barComplete = () => summary()?.complete === true && (running() || linger())
  const barStopped = () =>
    linger() && (failed() || (plan() !== undefined && summary()?.complete !== true))

  const heading = () => {
    if (linger()) {
      if (!plan()) return undefined
      return summary()?.complete && !failed() ? "Done" : "Stopped"
    }
    if (summary()) return summary()?.complete ? "Finishing" : "Plan"
    return "Working"
  }
  const count = () => {
    const current = summary()
    return current ? `${current.completed}/${current.total}` : undefined
  }
  const detail = () => {
    if (!label()) return undefined
    const current = summary()
    if (current?.complete) return "All tasks complete"
    if (current?.current) return current.current.content
    if (!plan()) return activityLabel(messages())
    return undefined
  }
  const remaining = createMemo(() => {
    if (!elapsed()) return undefined
    const start = startedAt()
    return start === undefined ? undefined : formatElapsed(now() - start)
  })

  const theme = () => props.context.theme
  const headingColor = () => {
    if (linger()) {
      return summary()?.complete && !failed()
        ? theme().text.feedback.success.base
        : theme().text.feedback.error.base
    }
    if (summary()?.complete) return theme().text.feedback.success.base
    return theme().text.muted
  }

  return (
    <Show when={shown()}>
      <box flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1}>
        <box flexDirection="row" justifyContent="space-between" gap={2} overflow="hidden">
          <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
            <Show when={heading()}>
              <text fg={headingColor()} flexShrink={0}>
                {heading()}
              </text>
            </Show>
            <Show when={count()}>
              <text fg={theme().text.muted} flexShrink={0}>
                {count()}
              </text>
            </Show>
            <Show when={detail()}>
              <text fg={theme().text.base} wrapMode="none" overflow="hidden" flexShrink={1}>
                {detail()}
              </text>
            </Show>
          </box>
          <Show when={remaining()}>
            <text fg={theme().text.muted} flexShrink={0}>
              {remaining()}
            </text>
          </Show>
        </box>
        <progress_bar
          width="100%"
          height={1}
          flexShrink={0}
          fraction={fraction()}
          active={barActive()}
          indeterminate={indeterminate()}
          complete={barComplete()}
          stopped={barStopped()}
          animations={animate()}
          fillColor={theme().text.feedback.info.base}
          activeColor={theme().text.base}
          trackColor={theme().text.muted}
          shimmerColor={theme().text.base}
          successColor={theme().text.feedback.success.base}
          errorColor={theme().text.feedback.error.base}
          backgroundColor={theme().background.base}
        />
      </box>
    </Show>
  )
}

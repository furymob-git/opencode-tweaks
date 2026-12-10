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
  clamp,
  completionAt,
  createSpring,
  fillCells,
  RAIL_COMPLETION_MS,
  RAIL_FPS,
  RAIL_GLOW_RADIUS,
  railBrightness,
  railGlowCenter,
  railGlowLevel,
  railTravelPeriod,
  type Spring,
  springAtRest,
  springStep,
} from "../progress/animation"
import { estimateSummary, readEstimate } from "../progress/estimate"
import {
  activityLabel,
  completionLinger,
  formatElapsed,
  type ProgressMode,
  planProgress,
  progressVisible,
  readPlan,
  turnBoundary,
  turnEnded,
  turnEndedByClock,
  turnStartedAt,
} from "../progress/plan"
import { progressSetting, progressTweak } from "./progress"
import type { ProgressController } from "./progress-sync"
import type { SettingsStore } from "./settings"

// The update footer runs on the renderer's full 60 fps clock with a 32 ms cap,
// so the spring integrates the same way here.
const BAR_FPS = RAIL_FPS
const FILL_GLYPH = "━"
const TRACK_GLYPH = "·"
const GLOW_FLOOR = 1 / 32
// The native rail's glow spans twelve cells. The strip draws it four cells
// wider, two on each side, so the moving highlight reads at a glance.
const GLOW_RADIUS = RAIL_GLOW_RADIUS + 2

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
  successColor?: ColorInput
  errorColor?: ColorInput
  backgroundColor?: ColorInput
}

/**
 * The rail from OpenCode's update footer, drawn cell by cell. The fill follows
 * a critically damped spring, a radius-6 highlight travels along the filled
 * part every 900 ms, and completion washes the whole rail into the success
 * color over 420 ms. Like the footer, it ticks only while something moves; it
 * is not a Solid re-render.
 */
export class ProgressBarRenderable extends Renderable {
  private _target: number
  private _spring: Spring
  private _fillMoving = false
  private _glowClock = 0
  private _completionClock = 0
  private _completionAnimating = false
  private _active: boolean
  private _indeterminate: boolean
  private _complete: boolean
  private _stopped: boolean
  private _animations: boolean
  private _fillColor: RGBA
  private _activeColor: RGBA
  private _trackColor: RGBA
  private _successColor: RGBA
  private _errorColor: RGBA
  private _background: RGBA
  private readonly _scratch = RGBA.fromInts(0, 0, 0)

  constructor(ctx: RenderContext, options: ProgressBarOptions = {}) {
    super(ctx, { ...options, height: 1 })

    this._target = clamp(options.fraction ?? 0)
    this._spring = createSpring(this._target)
    this._active = options.active ?? false
    this._indeterminate = options.indeterminate ?? false
    this._complete = options.complete ?? false
    this._stopped = options.stopped ?? false
    this._animations = options.animations ?? true

    this._fillColor = parseColor(options.fillColor ?? RGBA.defaultForeground())
    this._activeColor = parseColor(options.activeColor ?? this._fillColor)
    this._trackColor = parseColor(options.trackColor ?? this._fillColor)
    this._successColor = parseColor(options.successColor ?? this._fillColor)
    this._errorColor = parseColor(options.errorColor ?? this._fillColor)
    this._background = parseColor(options.backgroundColor ?? RGBA.defaultBackground())

    if (this._complete) this._completionClock = this._animations ? 0 : RAIL_COMPLETION_MS
    this._completionAnimating = this._complete && this._animations && !this._stopped
    this.syncAnimation()
  }

  set fraction(value: number) {
    const next = clamp(value)
    if (next === this._target) return

    this._target = next
    if (!this._animations) {
      this._spring.value = next
      this._spring.velocity = 0
    }
    this.changed()
  }

  set active(value: boolean) {
    if (value === this._active) return
    this._active = value
    if (value) this._glowClock = 0
    this.changed()
  }

  set indeterminate(value: boolean) {
    if (value === this._indeterminate) return
    this._indeterminate = value
    if (value) this._glowClock = 0
    this.changed()
  }

  set complete(value: boolean) {
    if (value === this._complete) return
    this._complete = value
    this._completionClock = 0
    this._completionAnimating = value && this._animations && !this._stopped
    if (!this._animations) this._completionClock = value ? RAIL_COMPLETION_MS : 0
    this.changed()
  }

  set stopped(value: boolean) {
    if (value === this._stopped) return
    this._stopped = value
    if (value) this._completionAnimating = false
    this.changed()
  }

  set animations(value: boolean) {
    if (value === this._animations) return
    this._animations = value
    if (!value) {
      this._spring.value = this._target
      this._spring.velocity = 0
      this._completionAnimating = false
      this._completionClock = this._complete ? RAIL_COMPLETION_MS : 0
      this._glowClock = 0
    } else {
      this._completionClock = 0
      this._completionAnimating = this._complete && !this._stopped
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
    this._fillMoving = this._animations && !springAtRest(this._spring, this._target)
    const animating =
      this._animations &&
      (this._active || this._indeterminate || this._fillMoving || this._completionAnimating)
    const fps = animating ? BAR_FPS : undefined
    if (this.animationFps !== fps) this.animationFps = fps
  }

  protected override onAnimationTick(deltaTime: number, _ticks: number, _time: number): void {
    if (this._fillMoving) springStep(this._spring, this._target, deltaTime)

    if (this._active || this._indeterminate) this._glowClock += deltaTime

    if (this._completionAnimating) {
      this._completionClock = Math.min(
        RAIL_COMPLETION_MS,
        this._completionClock + Math.max(0, deltaTime),
      )
      if (this._completionClock >= RAIL_COMPLETION_MS) this._completionAnimating = false
    }

    this.syncAnimation()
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
      this.drawScanner(buffer, width, x, y, background)
      return
    }

    const filled = fillCells(this._spring.value, width)
    if (this._active && !this._complete && !this._stopped && filled === 0) {
      this.drawScanner(buffer, width, x, y, background)
      return
    }

    const completion = this._complete ? completionAt(this._completionClock) : 0
    const glowing = this._active && !this._complete && !this._stopped && this._animations
    const period = railTravelPeriod(Math.max(1, filled), GLOW_RADIUS)
    const center = glowing
      ? railGlowCenter((this._glowClock % period) / period, filled, GLOW_RADIUS)
      : -GLOW_RADIUS

    for (let index = 0; index < width; index++) {
      const onFill = index < filled
      const level =
        glowing && onFill ? railBrightness(railGlowLevel(index, center, GLOW_RADIUS)) : 0
      let glyph = onFill ? FILL_GLYPH : TRACK_GLYPH
      let color = onFill
        ? level > 0
          ? this.blend(this._fillColor, this._activeColor, level)
          : this._fillColor
        : this._trackColor

      if (this._stopped && onFill) color = this._errorColor

      if (this._complete) {
        glyph = FILL_GLYPH
        color = this.blend(color, this._successColor, completion)
      }

      buffer.setCell(x + index, y, glyph, color, background)
    }
  }

  /** No plan: the same glow, scanning a full-width empty rail. */
  private drawScanner(
    buffer: OptimizedBuffer,
    width: number,
    x: number,
    y: number,
    background: RGBA,
  ): void {
    if (!this._animations) {
      const start = Math.floor(width * 0.35)
      const end = Math.max(start + 1, Math.ceil(width * 0.65))
      for (let index = 0; index < width; index++) {
        const onFill = index >= start && index < end
        buffer.setCell(
          x + index,
          y,
          onFill ? FILL_GLYPH : TRACK_GLYPH,
          onFill ? this._fillColor : this._trackColor,
          background,
        )
      }
      return
    }

    const period = railTravelPeriod(width, GLOW_RADIUS)
    const phase = (this._glowClock % period) / period
    const center = phase * (width + GLOW_RADIUS * 2) - GLOW_RADIUS

    for (let index = 0; index < width; index++) {
      const level = railBrightness(railGlowLevel(index, center, GLOW_RADIUS))
      if (level < GLOW_FLOOR) {
        buffer.setCell(x + index, y, TRACK_GLYPH, this._trackColor, background)
        continue
      }
      buffer.setCell(
        x + index,
        y,
        FILL_GLYPH,
        this.blend(this._fillColor, this._activeColor, level),
        background,
      )
    }
  }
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
  const modelEstimate = () => setting("estimate") === true
  const elapsed = () => setting("elapsed") === true
  const animate = () => setting("animate") === true
  const fallback = () => setting("fallback") === true
  const mode = (): ProgressMode => (setting("mode") === "auto" ? "auto" : "command")

  const messages = createMemo(() => props.context.data.session.message.list(props.sessionID) ?? [])
  const session = createMemo(() => props.context.data.session.get(props.sessionID))
  const failed = () => {
    const outcome = session()?.outcome
    return outcome === "failed" || outcome === "interrupted"
  }
  const startedAt = createMemo(() => turnStartedAt(session()?.time?.busy, messages()))
  const boundary = createMemo(() => turnBoundary(startedAt(), messages()))
  // The status store can trail the execution events. The client writes an idle
  // message when the turn ends and the session clock records the idle moment,
  // so the strip stops on either signal instead of waiting for the next prompt
  // to clear a stale running status.
  const running = createMemo(
    () =>
      props.context.data.session.status(props.sessionID) === "running" &&
      !turnEnded(messages(), boundary()) &&
      !turnEndedByClock(session()?.time, boundary()),
  )
  const plan = createMemo(() =>
    readPlan({
      messages: messages(),
      startedAt: startedAt(),
      boundary: session()?.revert?.messageID,
    }),
  )
  const estimate = createMemo(() =>
    modelEstimate()
      ? readEstimate({
          messages: messages(),
          startedAt: startedAt(),
          boundary: session()?.revert?.messageID,
        })
      : undefined,
  )
  const summary = createMemo(() => {
    const currentPlan = plan()
    if (currentPlan?.fresh) return planProgress(currentPlan)
    const currentEstimate = estimate()
    // A successful turn end is completion; the model does not need to write 100.
    if (currentEstimate) return estimateSummary(currentEstimate, !running() && !failed())
    if (currentPlan) return planProgress(currentPlan)
    return undefined
  })

  const visible = createMemo(() =>
    progressVisible({
      enabled: enabled(),
      mode: mode(),
      running: running(),
      armed: props.progress.armed(props.sessionID),
      hasPlan: plan() !== undefined,
      hasEstimate: estimate() !== undefined,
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

  // The strip holds after the turn ends according to the setting, then
  // disappears. A `never` hold stays until the next turn starts; this effect
  // clears it there, and the fresh turn decides whether the strip belongs.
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
    if (lingerTimer) {
      clearTimeout(lingerTimer)
      lingerTimer = undefined
    }
    const hold = completionLinger(setting("linger"))
    if (hold === "never") return
    lingerTimer = setTimeout(() => {
      lingerTimer = undefined
      setLinger(false)
    }, hold)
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

  const fraction = () => summary()?.fraction ?? 0
  const indeterminate = () => summary() === undefined && running()
  const barActive = () => running() && summary()?.complete !== true && !linger()
  const barComplete = () => summary()?.complete === true && (running() || linger())
  const barStopped = () =>
    linger() && (failed() || (summary() !== undefined && summary()?.complete !== true))

  const heading = () => {
    if (linger()) {
      if (!summary()) return undefined
      return summary()?.complete && !failed() ? "Done" : "Stopped"
    }
    if (summary()) {
      if (summary()?.complete) return "Finishing"
      return summary()?.source === "estimate" ? "Progress" : "Plan"
    }
    return "Working"
  }
  const count = () => summary()?.count
  const labelTask = createMemo(() => {
    const current = summary()
    if (current?.current) return current.current
    const currentPlan = plan()
    return currentPlan ? planProgress(currentPlan).current : undefined
  })
  const detail = () => {
    if (!label()) return undefined
    const current = summary()
    if (current?.complete) return current.source === "estimate" ? "Complete" : "All tasks complete"
    const task = labelTask()
    if (task) return task.content
    return activityLabel(messages())
  }
  const remaining = createMemo(() => {
    if (!elapsed()) return undefined
    const start = startedAt()
    return start === undefined ? undefined : formatElapsed(now() - start)
  })

  const theme = () => props.context.theme
  const agents = createMemo(() =>
    (
      props.context.data.location.agent.list(session()?.location ?? props.context.location) ?? []
    ).filter((agent) => !agent.hidden),
  )
  // OpenCode paints an agent with its configured six-digit colour, or with the
  // categorical palette in visible-agent order. Mirroring that keeps the rail
  // identical to the agent label and prompt border above it.
  const agentColor = (): ColorInput => {
    const list = agents()
    const index = Math.max(
      0,
      list.findIndex((agent) => agent.id === session()?.agent),
    )
    const custom = list[index]?.color
    if (custom && /^#[0-9a-f]{6}$/i.test(custom)) return custom
    const scale = theme().categorical[index % Math.max(1, theme().categorical.length)]
    return scale?.[400] ?? theme().hue.accent[400] ?? theme().text.base
  }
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
          fillColor={agentColor()}
          activeColor={theme().text.base}
          trackColor={theme().text.muted}
          successColor={theme().text.feedback.success.base}
          errorColor={theme().text.feedback.error.base}
          backgroundColor={theme().background.base}
        />
      </box>
    </Show>
  )
}

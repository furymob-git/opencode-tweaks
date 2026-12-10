/**
 * The rail from OpenCode's update footer: a spring-glided fill, a glow pulse
 * that travels along the filled cells, and a soft completion wash.
 *
 * Constants and formulas mirror `packages/cli/src/services/update-preflight.tsx`
 * in the OpenCode source (stiffness 110, critical damping, 32 ms step cap,
 * glow radius 6, 900 ms pulse on its 30-cell rail, 420 ms completion) so the
 * strip moves the same way when a version-mismatched service is replaced on
 * startup.
 */
export const RAIL_FPS = 60
export const RAIL_STIFFNESS = 110
export const RAIL_DAMPING = 2 * Math.sqrt(RAIL_STIFFNESS)
export const RAIL_MAX_STEP_MS = 32
export const RAIL_GLOW_RADIUS = 6
export const RAIL_PULSE_MS = 900
export const RAIL_COMPLETION_MS = 420
export const RAIL_RAMP_STEPS = 32
export const RAIL_REST = 0.0005

export type Spring = { value: number; velocity: number }

export const clamp = (value: number) => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))

export const smoothstep = (value: number) => value * value * (3 - 2 * value)

export function createSpring(value: number): Spring {
  return { value: clamp(value), velocity: 0 }
}

export function springAtRest(spring: Spring, target: number): boolean {
  return Math.abs(target - spring.value) < RAIL_REST && Math.abs(spring.velocity) < RAIL_REST
}

/** One semi-implicit Euler step, capped and ordered like the update footer. */
export function springStep(spring: Spring, target: number, deltaTime: number): boolean {
  const elapsed = Math.min(RAIL_MAX_STEP_MS, Math.max(0, deltaTime)) / 1_000
  spring.velocity +=
    (RAIL_STIFFNESS * (target - spring.value) - RAIL_DAMPING * spring.velocity) * elapsed
  spring.value += spring.velocity * elapsed

  if (springAtRest(spring, target)) {
    spring.value = target
    spring.velocity = 0
    return false
  }
  return true
}

/** Native glow geometry: a radius-6 highlight sweeping the filled span. */
export function railGlowCenter(pulse: number, filled: number, radius = RAIL_GLOW_RADIUS): number {
  const span = Math.max(1, filled + radius * 2)
  return (pulse % 1) * span - radius
}

export function railGlowLevel(index: number, center: number, radius = RAIL_GLOW_RADIUS): number {
  const distance = Math.abs(index - center)
  if (distance >= radius) return 0
  return (1 - distance / radius) ** 2
}

/** The 32-step palette lookup the footer uses for the rail, mirrored here. */
export function railBrightness(level: number): number {
  return Math.round(clamp(level) * RAIL_RAMP_STEPS) / RAIL_RAMP_STEPS
}

/**
 * The footer crosses its 30-cell rail in 900 ms. A wider rail keeps the same
 * cell speed by stretching the period, so the highlight never turns into a blur.
 */
export function railTravelPeriod(width: number, radius = RAIL_GLOW_RADIUS): number {
  const cells = Math.max(1, width + radius * 2)
  return Math.max(RAIL_PULSE_MS, (cells / (30 + RAIL_GLOW_RADIUS * 2)) * RAIL_PULSE_MS)
}

/** The number of whole cells filled at a fraction. */
export function fillCells(fraction: number, width: number): number {
  const cells = Math.max(0, Math.floor(width))
  return Math.max(0, Math.min(cells, Math.round(clamp(fraction) * cells)))
}

/** Completion wash, eased over the footer's 420 ms transition. */
export function completionAt(elapsed: number): number {
  return smoothstep(clamp(elapsed / RAIL_COMPLETION_MS))
}

/** The same sweep geometry OpenCode uses for its tab pulse. */
export const SWEEP_DURATION = 2_800
export const SWEEP_HEAD = 4
export const SWEEP_TAIL = 18
export const FILL_DURATION = 450

export const clamp = (value: number) => Math.max(0, Math.min(1, value))

export const smootherstep = (value: number) =>
  value * value * value * (value * (value * 6 - 15) + 10)

export const coast = (value: number) => {
  const ramp = 0.2
  if (value < ramp) return (value * value) / (2 * ramp * (1 - ramp))
  if (value > 1 - ramp) return 1 - ((1 - value) * (1 - value)) / (2 * ramp * (1 - ramp))
  return (value - ramp / 2) / (1 - ramp)
}

/** A soft head and a long tail around the sweep front. */
export function intensityAt(index: number, front: number, head: number, tail: number): number {
  const distance = front - index
  return distance < 0
    ? smootherstep(clamp(1 + distance / head))
    : smootherstep(clamp(1 - distance / tail))
}

/** Two fronts half a cycle apart, so the highlight crosses and returns without a hard reset. */
export function sweepFronts(clock: number, width: number): readonly [number, number] {
  const cycles = clock / SWEEP_DURATION
  const progress = cycles % 1
  const start = -SWEEP_HEAD
  const end = width - 1 + SWEEP_TAIL
  const second = cycles < 0.5 ? 0 : (cycles + 0.5) % 1
  return [start + coast(progress) * (end - start), start + coast(second) * (end - start)]
}

/** The number of whole cells filled at a fraction. */
export function fillCells(fraction: number, width: number): number {
  const cells = Math.max(0, Math.floor(width))
  return Math.max(0, Math.min(cells, Math.round(clamp(fraction) * cells)))
}

/** Eased fill value between two fractions. */
export function fillAt(from: number, to: number, elapsed: number): number {
  const progress = clamp(elapsed / FILL_DURATION)
  return from + (to - from) * smootherstep(progress)
}

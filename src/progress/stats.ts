export interface ProjectProgressStats {
  /** Turns where the strip became visible. */
  bars: number
  /** New todo plans observed. */
  plans: number
  /** `/progress` invocations. */
  commands: number
  /** Milliseconds of running turns the strip followed. */
  trackedMs: number
  /** Turns that ended with every non-cancelled todo complete. */
  completed: number
  lastAt?: number
}

export interface ProgressStats {
  version: 1
  projects: Record<string, ProjectProgressStats>
}

export function emptyProgressStats(): ProgressStats {
  return { version: 1, projects: {} }
}

export function emptyProjectStats(): ProjectProgressStats {
  return { bars: 0, plans: 0, commands: 0, trackedMs: 0, completed: 0 }
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

/** Reads one project's counters, filling fields an older file may not have. */
export function projectStats(stats: ProgressStats, project: string): ProjectProgressStats {
  const stored = stats.projects[project]
  if (!stored) return emptyProjectStats()

  return {
    bars: finite(stored.bars),
    plans: finite(stored.plans),
    commands: finite(stored.commands),
    trackedMs: finite(stored.trackedMs),
    completed: finite(stored.completed),
    lastAt: typeof stored.lastAt === "number" ? stored.lastAt : undefined,
  }
}

function ensure(stats: ProgressStats, project: string): ProjectProgressStats {
  const current = stats.projects[project]
  if (current) return current

  const next = emptyProjectStats()
  stats.projects[project] = next
  return next
}

function touch(stats: ProgressStats, project: string, at: number): ProjectProgressStats {
  const current = ensure(stats, project)
  if (Number.isFinite(at)) current.lastAt = at
  return current
}

export function recordShown(stats: ProgressStats, project: string, at: number): void {
  const current = touch(stats, project, at)
  current.bars += 1
}

export function recordPlan(stats: ProgressStats, project: string, at: number): void {
  const current = touch(stats, project, at)
  current.plans += 1
}

export function recordCommand(stats: ProgressStats, project: string, at: number): void {
  const current = touch(stats, project, at)
  current.commands += 1
}

export function recordEnd(
  stats: ProgressStats,
  project: string,
  milliseconds: number,
  complete: boolean,
  at: number,
): void {
  const current = touch(stats, project, at)
  current.trackedMs += finite(milliseconds)
  if (complete) current.completed += 1
}

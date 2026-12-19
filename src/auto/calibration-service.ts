import { readFileSync } from "node:fs"
import { join } from "node:path"
import { type CalibrationReport, microTasks, runCalibration } from "./calibrate"
import { isFreeModel, modelPool } from "./models"

/** The host pieces the calibration RPC uses, declared structurally. */
export interface CalibrationContext {
  readonly location: { readonly directory: string }
  readonly model: { list(): Promise<{ readonly data: readonly unknown[] }> }
  readonly experimental: {
    readonly generate: {
      readonly text: (input: {
        readonly prompt: string
        readonly model?: { readonly providerID: string; readonly id: string }
      }) => Promise<{ readonly text: string }>
    }
  }
}

export interface CalibrationOptions {
  /** Free models to probe, two by default. */
  readonly models?: number
  readonly tasks?: number
  readonly sources?: readonly { readonly path: string; readonly text: string }[]
  readonly read?: (path: string) => string
}

const SOURCE_FILES = ["src/auto/models.ts", "src/auto/policy.ts", "src/auto/escalation.ts"]

/** Real files of the workspace, bounded, skipping anything unreadable. */
export function calibrationSources(
  directory: string,
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
  files: readonly string[] = SOURCE_FILES,
): Array<{ path: string; text: string }> {
  return files.flatMap((file) => {
    try {
      return [{ path: file, text: read(join(directory, file)).slice(0, 2400) }]
    } catch {
      return []
    }
  })
}

/**
 * Runs the probe from an Auto RPC. Only zero-cost models are ever asked; a
 * couple of paid entries ride along so the report can say they were skipped.
 */
export async function calibrate(
  context: CalibrationContext,
  options: CalibrationOptions = {},
): Promise<CalibrationReport> {
  const pool = modelPool((await context.model.list()).data)
  const free = pool.filter(isFreeModel).slice(0, Math.max(1, options.models ?? 2))
  const paid = pool.filter((model) => !isFreeModel(model)).slice(0, 2)
  const sources = options.sources ?? calibrationSources(context.location.directory, options.read)

  return runCalibration({
    tasks: microTasks(sources, options.tasks ?? 3),
    models: [...free, ...paid].map((model) => ({
      providerID: model.providerID,
      id: model.id,
      free: isFreeModel(model),
    })),
    ask: async (model, prompt) =>
      (
        await context.experimental.generate.text({
          prompt,
          model: { providerID: model.providerID, id: model.id },
        })
      ).text,
  })
}

import { autoTweak } from "./auto"
import { costTweak } from "./cost"
import { limitsTweak } from "./limits"
import { modelTweak } from "./model"
import { portableTweak } from "./portable"
import { progressTweak } from "./progress"
import { quotaTweak } from "./quota"
import { spendTweak } from "./spend"
import { tokensTweak } from "./tokens"
import type { Tweak } from "./types"

/**
 * Every tweak shown by `/tweaks`. The order defines the sections and the rows
 * inside them, so keep each section's tweaks together.
 */
export const tweaks: readonly Tweak[] = [
  quotaTweak,
  limitsTweak,
  spendTweak,
  tokensTweak,
  costTweak,
  modelTweak,
  progressTweak,
  portableTweak,
  autoTweak,
]

export function findTweak(id: string): Tweak | undefined {
  return tweaks.find((tweak) => tweak.id === id)
}

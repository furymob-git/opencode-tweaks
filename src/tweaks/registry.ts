import { costTweak } from "./cost"
import { limitsTweak } from "./limits"
import { modelTweak } from "./model"
import { portableTweak } from "./portable"
import { quotaTweak } from "./quota"
import { spendTweak } from "./spend"
import { tokensTweak } from "./tokens"
import type { Tweak } from "./types"

/** Every tweak shown by `/tweaks`. Add new definitions here. */
export const tweaks: readonly Tweak[] = [
  quotaTweak,
  limitsTweak,
  spendTweak,
  portableTweak,
  tokensTweak,
  costTweak,
  modelTweak,
]

export function findTweak(id: string): Tweak | undefined {
  return tweaks.find((tweak) => tweak.id === id)
}

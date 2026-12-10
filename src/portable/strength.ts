/**
 * A deliberately conservative estimate of how hard a password is to guess
 * offline. It counts the character classes in use, then caps the result by the
 * number of distinct characters, so repeated strings do not look strong. Common
 * fragments and long runs such as "abcdef" are treated as very weak.
 *
 * The number is an indicator, not a promise: scrypt makes each guess expensive,
 * but only a long random passphrase gives a high score.
 */
export type PasswordLevel = "empty" | "very-weak" | "weak" | "fair" | "strong" | "very-strong"

export interface PasswordStrength {
  /** Estimated entropy in bits, rounded for display. */
  readonly bits: number
  /** Share of a full bar, from 0 to 100. */
  readonly percent: number
  readonly level: PasswordLevel
  readonly label: string
}

/** The bar is full at this many bits, which is already far beyond guessing. */
const FULL_BITS = 100

/** Obvious fragments that make a password quick to try. */
const COMMON_FRAGMENTS = [
  "password",
  "motdepasse",
  "mot de passe",
  "123456",
  "qwerty",
  "azerty",
  "letmein",
  "welcome",
  "admin",
  "opencode",
] as const

const LEVELS: readonly {
  readonly min: number
  readonly level: Exclude<PasswordLevel, "empty">
  readonly label: string
}[] = [
  { min: 80, level: "very-strong", label: "Very strong" },
  { min: 64, level: "strong", label: "Strong" },
  { min: 48, level: "fair", label: "Fair" },
  { min: 28, level: "weak", label: "Weak" },
  { min: 0, level: "very-weak", label: "Very weak" },
]

const FALLBACK_LEVEL = { level: "very-weak" as const, label: "Very weak" }

export function passwordStrength(password: string): PasswordStrength {
  if (password.length === 0) {
    return { bits: 0, percent: 0, level: "empty", label: "Empty" }
  }

  const bits = estimatePasswordBits(password)
  const percent = Math.min(100, Math.round((bits / FULL_BITS) * 100))
  const level = LEVELS.find((entry) => bits >= entry.min) ?? FALLBACK_LEVEL
  return { bits, percent, level: level.level, label: level.label }
}

/** The raw entropy estimate, before rounding. */
export function estimatePasswordBits(password: string): number {
  if (password.length === 0) return 0

  const pool = poolOf(password)
  const perCharacter = Math.log2(pool)

  // Repeating one character costs almost nothing: a single distinct symbol only
  // earns one character's worth of choice, however long the password is.
  const distinct = new Set(password).size
  let bits = Math.min(password.length * perCharacter, distinct * perCharacter)

  const lower = password.toLowerCase()
  if (COMMON_FRAGMENTS.some((fragment) => lower.includes(fragment))) bits = Math.min(bits, 24)
  if (hasSequence(password)) bits = Math.min(bits, 24)

  return Math.round(Math.max(0, bits))
}

function poolOf(password: string): number {
  let pool = 0
  if (/[a-z]/.test(password)) pool += 26
  if (/[A-Z]/.test(password)) pool += 26
  if (/[0-9]/.test(password)) pool += 10
  if (/[^A-Za-z0-9]/.test(password)) pool += 33
  return Math.max(pool, 1)
}

/** True when four or more neighboring characters count up or down together. */
function hasSequence(password: string): boolean {
  let run = 1
  for (let index = 1; index < password.length; index += 1) {
    const delta = password.charCodeAt(index) - password.charCodeAt(index - 1)
    if (delta === 1 || delta === -1) {
      run += 1
      if (run >= 4) return true
    } else {
      run = 1
    }
  }
  return false
}

import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const RESOURCE = "opencode-tweaks.portable"
const ACCOUNT_ENV = "OPENCODE_TWEAKS_VAULT_ACCOUNT"
const SECRET_ENV = "OPENCODE_TWEAKS_VAULT_SECRET"
const TIMEOUT_MS = 15_000

/**
 * Passwords are optional, so the vault is best-effort: a missing Windows
 * feature or a refused store leaves the password in memory only. The vault is
 * only ever reached from the server part through the typed RPC.
 */
export interface PasswordVault {
  available(): boolean
  get(sessionID: string): Promise<string | undefined>
  set(sessionID: string, password: string): Promise<boolean>
  remove(sessionID: string): Promise<void>
}

export interface VaultRunInput {
  readonly action: "get" | "set" | "remove"
  readonly account: string
  readonly secret?: string
}

export type VaultRunner = (input: VaultRunInput) => Promise<string | undefined>

export interface PasswordVaultOptions {
  /** Overrides the host platform, for tests. */
  readonly platform?: NodeJS.Platform
  /** Overrides the PowerShell executable, for tests. */
  readonly powershell?: string
  /** Overrides the executable check, for tests. */
  readonly exists?: (path: string) => boolean
  /** Overrides the PowerShell call, for tests. */
  readonly run?: VaultRunner
}

export function createPasswordVault(options: PasswordVaultOptions = {}): PasswordVault {
  const platform = options.platform ?? process.platform
  const powershell = options.powershell ?? defaultPowerShell()
  const exists = options.exists ?? existsSync
  const run = options.run ?? ((input) => runPowerShell(powershell, input))
  const supported = platform === "win32" && exists(powershell)

  return {
    available: () => supported,

    async get(sessionID) {
      if (!supported) return undefined
      try {
        return await run({ action: "get", account: sessionID })
      } catch {
        return undefined
      }
    },

    async set(sessionID, password) {
      if (!supported || password.length === 0) return false
      try {
        await run({ action: "set", account: sessionID, secret: password })
        return true
      } catch {
        return false
      }
    },

    async remove(sessionID) {
      if (!supported) return
      try {
        await run({ action: "remove", account: sessionID })
      } catch {
        // A missing password needs no removal.
      }
    },
  }
}

function defaultPowerShell(): string {
  const root = process.env.SystemRoot
  return root
    ? join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe"
}

const SCRIPTS: Record<VaultRunInput["action"], string> = {
  get: `
$ErrorActionPreference = 'Stop'
[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$vault = New-Object Windows.Security.Credentials.PasswordVault
$account = $env:${ACCOUNT_ENV}
try {
  $credential = $vault.Retrieve('${RESOURCE}', $account)
  $credential.RetrievePassword()
  [Console]::Out.Write($credential.Password)
} catch {
  exit 3
}
`,
  set: `
$ErrorActionPreference = 'Stop'
[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$vault = New-Object Windows.Security.Credentials.PasswordVault
$account = $env:${ACCOUNT_ENV}
$password = $env:${SECRET_ENV}
try {
  $existing = $vault.Retrieve('${RESOURCE}', $account)
  $vault.Remove($existing)
} catch {}
$credential = New-Object Windows.Security.Credentials.PasswordCredential('${RESOURCE}', $account, $password)
$vault.Add($credential)
`,
  remove: `
$ErrorActionPreference = 'Stop'
[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$vault = New-Object Windows.Security.Credentials.PasswordVault
$account = $env:${ACCOUNT_ENV}
try {
  $credential = $vault.Retrieve('${RESOURCE}', $account)
  $vault.Remove($credential)
} catch {}
`,
}

async function runPowerShell(
  powershell: string,
  input: VaultRunInput,
): Promise<string | undefined> {
  const encoded = Buffer.from(SCRIPTS[input.action], "utf16le").toString("base64")
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    [ACCOUNT_ENV]: input.account,
  }
  if (input.secret !== undefined) env[SECRET_ENV] = input.secret

  const { stdout } = await execFileAsync(
    powershell,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    {
      encoding: "utf8",
      env,
      maxBuffer: 64 * 1024,
      timeout: TIMEOUT_MS,
      windowsHide: true,
    },
  )

  if (input.action !== "get") return undefined
  return stdout.replace(/\r?\n$/, "")
}

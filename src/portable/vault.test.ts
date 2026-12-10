import { describe, expect, it } from "vitest"
import { createPasswordVault, type VaultRunInput } from "./vault"

describe("password vault", () => {
  it("is unavailable outside Windows", async () => {
    const vault = createPasswordVault({ platform: "linux", exists: () => true })

    expect(vault.available()).toBe(false)
    expect(await vault.get("ses_test")).toBeUndefined()
    expect(await vault.set("ses_test", "correct horse battery")).toBe(false)
    await expect(vault.remove("ses_test")).resolves.toBeUndefined()
  })

  it("is unavailable when PowerShell is missing", () => {
    const vault = createPasswordVault({
      platform: "win32",
      powershell: "powershell.exe",
      exists: () => false,
    })

    expect(vault.available()).toBe(false)
  })

  it("passes the account and secret to the runner", async () => {
    const calls: VaultRunInput[] = []
    const vault = createPasswordVault({
      platform: "win32",
      powershell: "powershell.exe",
      exists: () => true,
      run: async (input) => {
        calls.push(input)
        return input.action === "get" ? "correct horse battery" : undefined
      },
    })

    expect(vault.available()).toBe(true)
    expect(await vault.get("ses_a")).toBe("correct horse battery")
    expect(await vault.set("ses_a", "correct horse battery")).toBe(true)
    await vault.remove("ses_a")

    expect(calls).toEqual([
      { action: "get", account: "ses_a" },
      { action: "set", account: "ses_a", secret: "correct horse battery" },
      { action: "remove", account: "ses_a" },
    ])
  })

  it("treats a failing store as a miss", async () => {
    const vault = createPasswordVault({
      platform: "win32",
      powershell: "powershell.exe",
      exists: () => true,
      run: async () => {
        throw new Error("the vault refused the request")
      },
    })

    expect(await vault.get("ses_a")).toBeUndefined()
    expect(await vault.set("ses_a", "correct horse battery")).toBe(false)
    await expect(vault.remove("ses_a")).resolves.toBeUndefined()
  })
})

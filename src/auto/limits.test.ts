import { describe, expect, it } from "vitest"
import { delegationPermissions, ownedFiles, ownedPatterns } from "./limits"

describe("delegation limits", () => {
  it("normalizes owned paths into a file pattern and a tree pattern", () => {
    expect(ownedPatterns("src/a.ts")).toEqual(["src/a.ts", "src/a.ts/**"])
    expect(ownedPatterns(".\\src\\dir\\")).toEqual(["src/dir", "src/dir/**"])
    expect(ownedPatterns("src/dir/**")).toEqual(["src/dir", "src/dir/**"])
    expect(ownedPatterns("  ")).toEqual([])
  })

  it("strips a workspace prefix from owned paths", () => {
    expect(ownedFiles(["C:\\repo\\src\\a.ts", "src/b.ts"], "C:/repo")).toEqual([
      "src/a.ts",
      "src/b.ts",
    ])
    expect(ownedFiles(["src/a.ts"], undefined)).toEqual(["src/a.ts"])
    expect(ownedFiles(["D:/other/a.ts"], "C:/repo")).toEqual(["D:/other/a.ts"])
  })

  it("scopes edit, write and patch to the owned files", () => {
    const rules = delegationPermissions({
      mayEdit: true,
      mayShell: true,
      files: ["src/auth/client.ts"],
    })

    for (const action of ["edit", "write", "patch"]) {
      const forAction = rules.filter((rule) => rule.action === action)
      expect(forAction[0]).toEqual({ action, resource: "*", effect: "deny" })
      expect(forAction.slice(1)).toEqual([
        { action, resource: "src/auth/client.ts", effect: "allow" },
        { action, resource: "src/auth/client.ts/**", effect: "allow" },
      ])
    }
  })

  it("never opens edit for a read-only role, even with owned files", () => {
    const rules = delegationPermissions({
      mayEdit: false,
      mayShell: false,
      files: ["src/a.ts"],
    })

    expect(rules).toEqual([])
  })

  it("honors an explicit edit deny over the file scope", () => {
    const rules = delegationPermissions({
      mayEdit: true,
      mayShell: true,
      files: ["src/a.ts"],
      limits: { deny: ["edit"] },
    })

    expect(rules.filter((rule) => rule.effect === "allow")).toEqual([])
    expect(rules).toContainEqual({ action: "edit", resource: "*", effect: "deny" })
  })

  it("turns commands into an allowlist for both shell action names", () => {
    const rules = delegationPermissions({
      mayEdit: true,
      mayShell: true,
      files: [],
      limits: { commands: ["git", "npm test"] },
    })

    for (const action of ["shell", "bash"]) {
      expect(rules.filter((rule) => rule.action === action)).toEqual([
        { action, resource: "*", effect: "deny" },
        { action, resource: "git *", effect: "allow" },
        { action, resource: "npm test *", effect: "allow" },
      ])
    }
  })

  it("ignores commands when the role cannot run a shell", () => {
    const rules = delegationPermissions({
      mayEdit: false,
      mayShell: false,
      files: [],
      limits: { commands: ["git"] },
    })

    expect(rules).toEqual([])
  })

  it("keeps a wildcard command as written", () => {
    const rules = delegationPermissions({
      mayEdit: false,
      mayShell: true,
      files: [],
      limits: { commands: ["git *", "  "] },
    })

    expect(rules).toContainEqual({ action: "shell", resource: "git *", effect: "allow" })
    expect(rules.filter((rule) => rule.effect === "allow")).toHaveLength(2)
  })

  it("denies other tools plainly and never asks", () => {
    const rules = delegationPermissions({
      mayEdit: true,
      mayShell: true,
      files: [],
      limits: { deny: ["webfetch", "subagent"] },
    })

    expect(rules).toEqual([
      { action: "webfetch", resource: "*", effect: "deny" },
      { action: "subagent", resource: "*", effect: "deny" },
    ])
    expect(rules.some((rule) => rule.effect === "ask")).toBe(false)
  })

  it("puts every exception after its broad deny", () => {
    const rules = delegationPermissions({
      mayEdit: true,
      mayShell: true,
      files: ["a.ts"],
      limits: { commands: ["git"] },
    })

    for (const action of ["edit", "write", "patch", "shell", "bash"]) {
      const forAction = rules.filter((rule) => rule.action === action)
      const firstAllow = forAction.findIndex((rule) => rule.effect === "allow")
      if (firstAllow === -1) continue
      expect(forAction.slice(0, firstAllow).every((rule) => rule.effect === "deny")).toBe(true)
    }
  })
})

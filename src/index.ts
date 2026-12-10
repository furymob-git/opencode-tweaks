import { Plugin } from "@opencode/plugin"
import type { PortableTransfer } from "./portable/format"
import { createPortableStore } from "./portable/store"
import { createPasswordVault } from "./portable/vault"
import { readQuotas } from "./quota/service"
import { Portable, Quota } from "./rpc"

export default Plugin.define({
  id: "opencode-tweaks",
  async setup(context) {
    const portable = createPortableStore(context.location.directory)
    const vault = createPasswordVault()

    const quota = await context.rpc.register(Quota, {
      snapshot: async (input, call) => {
        // JSON Schema methods do not infer their input, so the shape is cast here.
        const { providerID } = input as { providerID?: string }
        return { snapshots: await readQuotas(context, providerID, call.signal) }
      },
    })

    const portableRegistration = await context.rpc.register(Portable, {
      scan: async () => {
        const scan = await portable.scan()
        return {
          directory: scan.directory,
          entries: scan.entries.map((entry) => ({ ...entry })),
        }
      },
      read: async (input) => {
        const { sessionID, password } = input as { sessionID: string; password?: string }
        const result = await portable.read(sessionID, password)
        // The JSON Schema types the transfer generically; the store has
        // already validated the shape it returns.
        return result as never
      },
      verify: async (input) => {
        const { sessionID, password } = input as { sessionID: string; password?: string }
        return { ok: await portable.verify(sessionID, password) }
      },
      write: async (input) => {
        const { data, force, createOnly, expectedUpdatedAt, anonymize, password } = input as {
          data: PortableTransfer
          force?: boolean
          createOnly?: boolean
          expectedUpdatedAt?: number
          anonymize?: boolean
          password?: string
        }
        return portable.write(data, {
          force,
          createOnly,
          expectedUpdatedAt,
          anonymize,
          password,
        })
      },
      rekey: async (input) => {
        const { sessionID, currentPassword, nextPassword, anonymize } = input as {
          sessionID: string
          currentPassword?: string
          nextPassword?: string
          anonymize?: boolean
        }
        return portable.rekey(sessionID, currentPassword, nextPassword, { anonymize })
      },
      remove: async (input) => {
        const { sessionID, expectedUpdatedAt } = input as {
          sessionID: string
          expectedUpdatedAt?: number
        }
        return portable.remove(sessionID, { expectedUpdatedAt })
      },
      recovery: async (input) => {
        const { data } = input as { data: PortableTransfer }
        return portable.recovery(data)
      },
      cleanup: async (input) => {
        const { path } = input as { path: string }
        await portable.cleanup(path)
        return { ok: true }
      },
      vaultAvailable: async () => ({ available: vault.available() }),
      vaultGet: async (input) => {
        const { sessionID } = input as { sessionID: string }
        return { password: await vault.get(sessionID) }
      },
      vaultSet: async (input) => {
        const { sessionID, password } = input as { sessionID: string; password: string }
        return { stored: await vault.set(sessionID, password) }
      },
      vaultRemove: async (input) => {
        const { sessionID } = input as { sessionID: string }
        await vault.remove(sessionID)
        return { removed: true }
      },
    })

    return async () => {
      await portableRegistration.dispose()
      await quota.dispose()
    }
  },
})

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { PORTABLE_HOME, PORTABLE_WORKSPACE } from "./anonymize"
import {
  encodePortable,
  legacyPortablePath,
  type PortableTransfer,
  portableDirectory,
  portablePath,
} from "./format"
import { createPortableStore } from "./store"

const directories: string[] = []

async function workspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "opencode-tweaks-store-"))
  directories.push(directory)
  return directory
}

function transfer(id = "ses_test", updated = 10): PortableTransfer {
  return {
    info: {
      id,
      projectID: "project",
      title: `Conversation ${id}`,
      time: { created: 1, updated },
      location: { directory: "C:\\work" },
    },
    messages: [{ id: "msg_1" }],
  }
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

describe("createPortableStore", () => {
  it("starts empty when the folder does not exist", async () => {
    const store = createPortableStore(await workspace())
    await expect(store.scan()).resolves.toMatchObject({ entries: [] })
  })

  it("writes, scans, and reads a conversation", async () => {
    const root = await workspace()
    const store = createPortableStore(root)
    const written = await store.write(transfer())
    expect(written.path).toBe(portablePath(root, "ses_test"))

    const scan = await store.scan()
    expect(scan.entries).toHaveLength(1)
    expect(scan.entries[0]).toMatchObject({
      sessionID: "ses_test",
      title: "Conversation ses_test",
      updatedAt: 10,
      status: "ok",
    })

    const read = await store.read("ses_test")
    expect(read.data?.info.id).toBe("ses_test")
    expect(read.data?.messages).toHaveLength(1)
  })

  it("anonymizes paths on request but keeps the user prompt", async () => {
    const root = await workspace()
    const home = "C:\\Users\\eli"
    const data: PortableTransfer = {
      info: {
        id: "ses_test",
        projectID: "project",
        title: "Conversation",
        time: { created: 1, updated: 10 },
        location: { directory: root },
      },
      messages: [
        {
          type: "user",
          text: `Read ${root}\\notes.txt and ${home}\\todo.txt`,
          files: [{ path: `${root}\\notes.txt` }],
        },
        { type: "assistant", content: [{ type: "text", text: `Home ${home}\\todo.txt` }] },
      ],
    }

    const store = createPortableStore(root, { home })
    await store.write(data, { anonymize: true })
    const read = await store.read("ses_test")
    const messages = read.data?.messages as Array<Record<string, unknown>>

    expect(read.data?.info.location.directory).toBe(PORTABLE_WORKSPACE)
    expect(messages[0]?.text).toBe(`Read ${root}\\notes.txt and ${home}\\todo.txt`)
    expect(messages[0]?.files).toEqual([{ path: `${PORTABLE_WORKSPACE}\\notes.txt` }])
    expect(messages[1]?.content).toEqual([
      { type: "text", text: `Home ${PORTABLE_HOME}\\todo.txt` },
    ])
  })

  it("reports a file that is not valid JSON", async () => {
    const root = await workspace()
    const path = portablePath(root, "ses_broken")
    await mkdir(portableDirectory(root), { recursive: true })
    await writeFile(path, "{", "utf8")

    const store = createPortableStore(root)
    const scan = await store.scan()
    expect(scan.entries[0]).toMatchObject({ sessionID: "ses_broken", status: "invalid" })
    expect((await store.read("ses_broken")).error).toBeDefined()
  })

  it("refuses to overwrite a broken file unless forced", async () => {
    const root = await workspace()
    await mkdir(portableDirectory(root), { recursive: true })
    await writeFile(portablePath(root, "ses_test"), "{", "utf8")
    const store = createPortableStore(root)

    await expect(store.write(transfer())).rejects.toThrow("invalid")
    await expect(store.write(transfer(), { force: true })).resolves.toMatchObject({
      path: portablePath(root, "ses_test"),
    })
    expect((await store.scan()).entries[0]?.status).toBe("ok")
  })

  it("refuses a first export when the file already exists", async () => {
    const store = createPortableStore(await workspace())
    await store.write(transfer())
    await expect(store.write(transfer(), { createOnly: true })).rejects.toThrow("already exists")
  })

  it("refuses a write when the file changed since it was read", async () => {
    const root = await workspace()
    const store = createPortableStore(root)
    await store.write(transfer("ses_test", 10))

    await store.write(transfer("ses_test", 12), { expectedUpdatedAt: 10 })
    const after = await store.read("ses_test")
    expect(after.data?.info.time.updated).toBe(12)
    await expect(store.write(transfer("ses_test", 13), { expectedUpdatedAt: 10 })).rejects.toThrow(
      "changed",
    )
  })

  it("removes a file and guards against a newer one", async () => {
    const root = await workspace()
    const store = createPortableStore(root)
    await store.write(transfer("ses_test", 10))

    await expect(store.remove("ses_test", { expectedUpdatedAt: 12 })).rejects.toThrow("changed")
    await expect(store.remove("ses_test", { expectedUpdatedAt: 10 })).resolves.toEqual({
      removed: true,
    })
    await expect(store.remove("ses_test")).resolves.toEqual({ removed: false })
  })

  it("locks an encrypted file and rekeys it without the plaintext", async () => {
    const root = await workspace()
    const store = createPortableStore(root)
    const password = "correct horse battery staple"

    await store.write(transfer(), { password })
    const scan = await store.scan()
    expect(scan.entries[0]).toMatchObject({ title: "Locked portable", locked: true })

    const locked = await store.read("ses_test")
    expect(locked).toMatchObject({ locked: true })
    await expect(store.write(transfer(), {})).rejects.toThrow("locked")
    await expect(store.verify("ses_test", "wrong password 123")).resolves.toBe(false)
    await expect(store.verify("ses_test", password)).resolves.toBe(true)

    await store.rekey("ses_test", password, "another strong password")
    await expect(store.verify("ses_test", password)).resolves.toBe(false)
    await expect(store.verify("ses_test", "another strong password")).resolves.toBe(true)

    await store.rekey("ses_test", "another strong password", undefined)
    const open = await store.read("ses_test")
    expect(open.data?.info.id).toBe("ses_test")
    expect((await store.scan()).entries[0]?.locked).toBeUndefined()
  })

  it("refuses to rekey without the current password", async () => {
    const root = await workspace()
    const store = createPortableStore(root)
    await store.write(transfer(), { password: "correct horse battery staple" })

    await expect(store.rekey("ses_test", undefined, "another strong password")).rejects.toThrow(
      "locked",
    )
    await expect(
      store.rekey("ses_test", "wrong password 123", "another strong password"),
    ).rejects.toThrow("Wrong password")
  })

  it("reads a legacy JSON file and migrates it to the compact format", async () => {
    const root = await workspace()
    const legacy = legacyPortablePath(root, "ses_test")
    await mkdir(portableDirectory(root), { recursive: true })
    await writeFile(legacy, encodePortable(transfer("ses_test", 10)), "utf8")

    const store = createPortableStore(root)
    const before = await store.scan()
    expect(before.entries[0]).toMatchObject({ sessionID: "ses_test", status: "ok" })
    expect((await store.read("ses_test")).data?.info.id).toBe("ses_test")

    await store.write(transfer("ses_test", 11), { expectedUpdatedAt: 10 })
    await expect(readFile(legacy)).rejects.toMatchObject({ code: "ENOENT" })
    expect((await store.read("ses_test")).data?.info.time.updated).toBe(11)
  })

  it("writes a recovery file that the native import can read", async () => {
    const store = createPortableStore(await workspace())
    const recovery = await store.recovery(transfer())
    const text = await readFile(recovery.path, "utf8")
    expect(JSON.parse(text)).toEqual(transfer())

    await store.cleanup(recovery.path)
    await expect(readFile(recovery.path, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("does not clean a path outside the recovery folder", async () => {
    const root = await workspace()
    const path = join(root, "keep.json")
    await writeFile(path, "keep", "utf8")

    const store = createPortableStore(root)
    await store.cleanup(path)
    await expect(readFile(path, "utf8")).resolves.toBe("keep")
  })
})

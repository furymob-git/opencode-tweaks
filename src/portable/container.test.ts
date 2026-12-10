import { describe, expect, it } from "vitest"
import {
  CONTAINER_HEADER_SIZE,
  CONTAINER_MAGIC,
  decodeContainer,
  encodeContainer,
} from "./container"
import { MIN_PASSWORD_LENGTH, type PortableTransfer } from "./format"

const password = "correct horse battery staple"

function transfer(): PortableTransfer {
  return {
    info: {
      id: "ses_test",
      projectID: "project",
      title: "A conversation",
      time: { created: 1, updated: 10 },
      location: { directory: "<workspace>" },
    },
    messages: Array.from({ length: 80 }, (_, index) => ({
      type: "assistant",
      text: `Repeated transcript line ${index % 4}`,
    })),
  }
}

describe("the portable container", () => {
  it("round trips a compressed transfer", async () => {
    const data = transfer()
    const encoded = await encodeContainer(data)
    expect(encoded.toString("ascii", 0, 4)).toBe(CONTAINER_MAGIC)
    expect(encoded.length).toBeLessThan(Buffer.byteLength(JSON.stringify(data)))

    const decoded = await decodeContainer(encoded)
    expect(decoded.error).toBeUndefined()
    expect(decoded.data).toEqual(data)
    expect(decoded.updatedAt).toBe(10)
    expect(decoded.encrypted).toBe(false)
  })

  it("locks an encrypted transfer until the right password arrives", async () => {
    const data = transfer()
    const encoded = await encodeContainer(data, { password })
    expect(encoded.length).toBeGreaterThan(CONTAINER_HEADER_SIZE)
    expect(encoded.includes(Buffer.from("A conversation"))).toBe(false)
    expect(encoded.includes(Buffer.from("<workspace>"))).toBe(false)

    const locked = await decodeContainer(encoded)
    expect(locked).toMatchObject({ locked: true, encrypted: true, updatedAt: 10 })

    const wrong = await decodeContainer(encoded, { password: "wrong password 123" })
    expect(wrong.error).toContain("Wrong password")

    const decoded = await decodeContainer(encoded, { password })
    expect(decoded.data).toEqual(data)
  })

  it("rejects a password that is too short", async () => {
    await expect(encodeContainer(transfer(), { password: "short" })).rejects.toThrow(
      `at least ${MIN_PASSWORD_LENGTH} characters`,
    )
  })

  it("detects a changed encrypted body", async () => {
    const encoded = await encodeContainer(transfer(), { password })
    encoded[encoded.length - 1] = (encoded[encoded.length - 1] ?? 0) ^ 1
    const decoded = await decodeContainer(encoded, { password })
    expect(decoded.error).toContain("Wrong password")
  })

  it("reports a foreign or broken file", async () => {
    expect((await decodeContainer(Buffer.from("not a portable file"))).error).toContain("too short")
    const encoded = Buffer.from("OCTP")
    expect((await decodeContainer(encoded)).error).toContain("too short")
  })
})

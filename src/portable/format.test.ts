import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  decodePortable,
  encodePortable,
  encodeRecovery,
  isSessionID,
  legacyPortablePath,
  PORTABLE_FORMAT,
  PORTABLE_VERSION,
  type PortableTransfer,
  portablePath,
  portableTitle,
  validateTransfer,
} from "./format"

const transfer: PortableTransfer = {
  info: {
    id: "ses_test",
    projectID: "project",
    title: "A conversation",
    time: { created: 1, updated: 2 },
    location: { directory: "C:\\work" },
  },
  messages: [{ id: "msg_1" }, { id: "msg_2" }],
}

describe("isSessionID", () => {
  it("accepts the host prefix", () => {
    expect(isSessionID("ses_e2c1509e8ffeXTvALxZa9xmp5t")).toBe(true)
  })

  it("rejects a path or a bare name", () => {
    expect(isSessionID("../ses_test")).toBe(false)
    expect(isSessionID("ses_test/../evil")).toBe(false)
    expect(isSessionID("test")).toBe(false)
  })
})

describe("portablePath", () => {
  it("keeps the file under .opencode/portable", () => {
    expect(portablePath("work", "ses_test")).toBe(
      join("work", ".opencode", "portable", "ses_test.portable"),
    )
  })

  it("keeps the legacy JSON path for migration", () => {
    expect(legacyPortablePath("work", "ses_test")).toBe(
      join("work", ".opencode", "portable", "ses_test.json"),
    )
  })

  it("refuses a session id that could escape the directory", () => {
    expect(() => portablePath("work", "..\\evil")).toThrow("Invalid session ID")
  })
})

describe("validateTransfer", () => {
  it("accepts the native export shape", () => {
    expect(validateTransfer(transfer)).toEqual(transfer)
  })

  it("rejects missing info, messages, and time", () => {
    expect(() => validateTransfer({ messages: [] })).toThrow("no session info")
    expect(() => validateTransfer({ info: transfer.info })).toThrow("no messages")
    expect(() => validateTransfer({ info: { ...transfer.info, time: {} }, messages: [] })).toThrow(
      "no session info",
    )
  })

  it("rejects a session id that is not a host id", () => {
    expect(() =>
      validateTransfer({ info: { ...transfer.info, id: "not-a-session" }, messages: [] }),
    ).toThrow("no session info")
  })
})

describe("encodePortable and decodePortable", () => {
  it("round trips a transfer", () => {
    const decoded = decodePortable(encodePortable(transfer))
    expect(decoded.file?.format).toBe(PORTABLE_FORMAT)
    expect(decoded.file?.version).toBe(PORTABLE_VERSION)
    expect(decoded.file?.data).toEqual(transfer)
  })

  it("reports a file from another format", () => {
    const text = JSON.stringify({ format: "something-else", version: 1, data: transfer })
    expect(decodePortable(text).error).toContain("unknown format")
  })

  it("reports an unsupported version", () => {
    const text = JSON.stringify({ format: PORTABLE_FORMAT, version: 2, data: transfer })
    expect(decodePortable(text).error).toContain("unsupported version")
  })

  it("reports broken JSON instead of throwing", () => {
    expect(decodePortable("{").error).toBeDefined()
  })
})

describe("encodeRecovery", () => {
  it("writes a plain transfer the native import can read", () => {
    expect(JSON.parse(encodeRecovery(transfer))).toEqual(transfer)
  })
})

describe("portableTitle", () => {
  it("falls back when the title is blank", () => {
    expect(portableTitle({ ...transfer.info, title: "  " })).toBe("Untitled conversation")
  })

  it("keeps the session title", () => {
    expect(portableTitle(transfer.info)).toBe("A conversation")
  })
})

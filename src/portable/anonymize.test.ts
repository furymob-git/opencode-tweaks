import { describe, expect, it } from "vitest"
import { anonymizePortable, PORTABLE_HOME, PORTABLE_WORKSPACE } from "./anonymize"
import type { PortableTransfer } from "./format"

const home = "C:\\Users\\eli"
const workspace = "C:\\Users\\eli\\Desktop\\app"

function transfer(): PortableTransfer {
  return {
    info: {
      id: "ses_test",
      projectID: "project",
      title: "Conversation",
      time: { updated: 1 },
      location: { directory: workspace },
    },
    messages: [
      {
        type: "user",
        text: `Read ${workspace}\\notes.txt and ${home}\\todo.txt`,
        files: [{ path: `${workspace}\\notes.txt` }],
      },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            state: {
              input: { path: `${workspace}\\notes.txt` },
              content: [{ type: "text", text: `Read file ${home}\\todo.txt` }],
            },
          },
        ],
      },
      {
        type: "shell",
        command: `Get-ChildItem ${home}`,
      },
    ],
  }
}

describe("anonymizePortable", () => {
  it("replaces the workspace before the home directory", () => {
    const result = anonymizePortable(transfer(), { home, workspace })
    expect(result.info.location.directory).toBe(PORTABLE_WORKSPACE)
    expect(result.messages[1]).toMatchObject({
      content: [
        {
          state: {
            input: { path: `${PORTABLE_WORKSPACE}\\notes.txt` },
            content: [{ text: `Read file ${PORTABLE_HOME}\\todo.txt` }],
          },
        },
      ],
    })
    expect(result.messages[2]).toMatchObject({ command: `Get-ChildItem ${PORTABLE_HOME}` })
  })

  it("keeps the user's prompt text as typed", () => {
    const result = anonymizePortable(transfer(), { home, workspace })
    expect(result.messages[0]).toMatchObject({
      text: `Read ${workspace}\\notes.txt and ${home}\\todo.txt`,
      files: [{ path: `${PORTABLE_WORKSPACE}\\notes.txt` }],
    })
  })

  it("handles forward slashes and quoted paths", () => {
    const data: PortableTransfer = {
      info: {
        id: "ses_test",
        projectID: "project",
        time: { updated: 1 },
        location: { directory: "C:/Users/eli/Desktop/app" },
      },
      messages: [{ type: "system", text: `Use "C:/Users/eli/Desktop/app/src"` }],
    }

    const result = anonymizePortable(data, { home, workspace })
    expect(result.info.location.directory).toBe(PORTABLE_WORKSPACE)
    expect(result.messages[0]).toMatchObject({ text: `Use "${PORTABLE_WORKSPACE}/src"` })
  })

  it("leaves a sibling folder alone", () => {
    const outside = "D:\\work\\app"
    const data: PortableTransfer = {
      info: {
        id: "ses_test",
        projectID: "project",
        time: { updated: 1 },
        location: { directory: outside },
      },
      messages: [{ type: "assistant", text: `${outside}-old\\file.ts` }],
    }

    const result = anonymizePortable(data, { home, workspace: outside })
    expect(result.messages[0]).toMatchObject({ text: `${outside}-old\\file.ts` })
  })

  it("works without a home directory and keeps ordinary strings", () => {
    const data: PortableTransfer = {
      info: {
        id: "ses_test",
        projectID: "project",
        time: { updated: 1 },
        location: { directory: workspace },
      },
      messages: [{ type: "assistant", text: "No path here" }],
    }

    const result = anonymizePortable(data, { workspace })
    expect(result.info.location.directory).toBe(PORTABLE_WORKSPACE)
    expect(result.messages[0]).toMatchObject({ text: "No path here" })
  })
})

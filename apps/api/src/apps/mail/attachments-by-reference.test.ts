// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A mail's attachments go by stored-file reference: the handler writes the MIME
// text around a `{ fileId }` segment and the host reads and encodes the file at
// send time. A reply carrying a few MB of PDFs used to inline the bytes into the
// Gmail request body, which the 1 MB request cap refused after dispatch, leaving
// the approval held as "maybe sent". The only cap is the provider's own message
// size (Gmail 25 MB, Outlook / Microsoft 365 or unknown 20 MB), on the encoded
// message, refused at staging and before sending.

import { describe, expect, it } from "bun:test"
import { mailPageRunner } from "~/apps/mail/test-page-write-bridge"

const runMail = mailPageRunner()
const MB = 1024 * 1024

function makeBridge(opts: {
  provider: "gmail" | "imap"
  fileSizes: number[]
  fetchError?: string
}) {
  const calls = {
    fetches: [] as Array<{ url: string; opts: any; rawLength: number }>,
    smtp: [] as any[],
    recorded: [] as string[],
    bytesReads: 0,
  }
  const account = {
    id: "account-1",
    owner_type: "org",
    owner_id: null,
    provider: opts.provider,
    email_address: "support@acme.example",
  }
  const conversation = {
    id: "conv-1",
    account_id: "account-1",
    owner_type: "org",
    owner_id: null,
    external_thread_id: "thread-1",
    subject: "Documents",
    labels: ["INBOX"],
    message_count: 1,
  }
  const inbound = {
    id: "msg-1",
    conversation_id: "conv-1",
    account_id: "account-1",
    external_message_id: "<inbound@example.com>",
    message_references: [],
    from_address: { name: "Customer", email: "customer@example.com" },
    direction: "inbound",
    sent_at: "2026-01-01T00:00:00Z",
  }
  const files = new Map(
    opts.fileSizes.map((size, i) => [
      `src-file-${i}`,
      { id: `src-file-${i}`, filename: `doc-${i}.pdf`, mimeType: "application/pdf", size },
    ]),
  )
  let copies = 0
  const bridge = {
    getUserId: () => "user-1",
    getOrgId: () => "org-1",
    db_findOne: async (entity: string, id: string) => {
      if (entity === "accounts" && id === "account-1") return JSON.stringify(account)
      if (entity === "conversations" && id === "conv-1") return JSON.stringify(conversation)
      return "null"
    },
    db_findMany: async (entity: string, optsJson: string) => {
      const o = JSON.parse(optsJson || "{}")
      if (entity === "messages" && o.where?.conversationId === "conv-1") {
        return JSON.stringify(o.where?.direction === "inbound" ? [inbound] : [])
      }
      if (entity === "messages" && o.where?.externalMessageId) {
        return JSON.stringify([{ id: "persisted-msg-1" }])
      }
      if (entity === "conversations") return JSON.stringify([conversation])
      return "[]"
    },
    db_insert: async (_e: string, dataJson: string) =>
      JSON.stringify({ id: "sent-1", ...JSON.parse(dataJson) }),
    db_update: async () => {},
    emit: async () => {},
    connections_getToken: async () => "token",
    mail_checkSendGuard: async () => JSON.stringify({ applies: false }),
    fetch: async (url: string, optsJson: string) => {
      const o = JSON.parse(optsJson)
      calls.fetches.push({ url, opts: o, rawLength: optsJson.length })
      if (opts.fetchError) throw new Error(opts.fetchError)
      return JSON.stringify({
        status: 200,
        body: JSON.stringify({ id: "gmail-msg-1", threadId: "thread-1" }),
      })
    },
    smtp_send: async (_c: string, _i: string, messageJson: string) => {
      calls.smtp.push(JSON.parse(messageJson))
      return JSON.stringify({ messageId: "<sent@example.com>" })
    },
    files_attachToParent: async (argsJson: string) => {
      const { sourceFileId } = JSON.parse(argsJson)
      const src = files.get(sourceFileId)!
      const id = `copied-${copies++}`
      files.set(id, { ...src, id })
      return JSON.stringify({ id, filename: src.filename, mimeType: src.mimeType })
    },
    files_describe: async (paramsJson: string) => {
      const { fileIds } = JSON.parse(paramsJson) as { fileIds: string[] }
      return JSON.stringify(
        fileIds
          .map((id) => files.get(id))
          .filter(Boolean)
          .map((f) => ({
            id: f!.id,
            filename: f!.filename,
            mimeType: f!.mimeType,
            sizeBytes: f!.size,
            encVersion: 0,
          })),
      )
    },
    files_getAttachmentBytes: async () => {
      calls.bytesReads++
      throw new Error("the bytes must not be read into the handler")
    },
    files_reparent: async () => JSON.stringify({ moved: 1 }),
    approval_recordStarted: async () => {},
    approval_recordEffectLanded: async () => {},
    approval_recordSucceeded: async () => {
      calls.recorded.push("succeeded")
    },
    approval_recordFailedNoEffect: async () => {
      calls.recorded.push("failed_no_effect")
    },
    approval_recordAmbiguous: async () => {
      calls.recorded.push("ambiguous")
    },
    log_info: () => {},
    log_warn: () => {},
    log_error: () => {},
    log_debug: () => {},
  }
  return { bridge, calls }
}

describe("mail attachments go by stored-file reference", () => {
  it("a Gmail reply with 6 MB of PDFs is uploaded with the files as references, never inlined", async () => {
    const { bridge, calls } = makeBridge({ provider: "gmail", fileSizes: [2 * MB, 2 * MB, 2 * MB] })
    const result = (await runMail({
      exportName: "agentMailReply",
      params: {
        conversationId: "conv-1",
        textBody: "Here are the documents.",
        attachments: ["src-file-0", "src-file-1", "src-file-2"],
      },
      bridge,
    })) as any
    expect(result.messageId).toBe("gmail-msg-1")
    expect(calls.recorded).toEqual(["succeeded"])
    expect(calls.bytesReads).toBe(0)
    expect(calls.fetches).toHaveLength(1)
    const [call] = calls.fetches
    expect(call.url).toBe(
      "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart",
    )
    expect(call.opts.headers["Content-Type"]).toMatch(/^multipart\/related; boundary=/)
    const segments = call.opts.body.segments as Array<{ text?: string; fileId?: string }>
    expect(segments.filter((s) => s.fileId).map((s) => s.fileId)).toEqual([
      "copied-0",
      "copied-1",
      "copied-2",
    ])
    // The whole request the handler hands over stays small: the files are not in it.
    expect(call.rawLength).toBeLessThan(64 * 1024)
    const text = segments.map((s) => s.text ?? `<${s.fileId}>`).join("")
    expect(text).toContain('{"threadId":"thread-1"}')
    expect(text).toContain("Content-Type: message/rfc822")
    expect(text).toContain('Content-Disposition: attachment; filename="doc-0.pdf"')
    expect(text).toContain('filename="doc-0.pdf"\r\n\r\n<copied-0>\r\n--')
  })

  it("an SMTP reply hands the files to the host by reference too", async () => {
    const { bridge, calls } = makeBridge({ provider: "imap", fileSizes: [3 * MB] })
    await runMail({
      exportName: "agentMailReply",
      params: { conversationId: "conv-1", textBody: "Attached.", attachments: ["src-file-0"] },
      bridge,
    })
    expect(calls.recorded).toEqual(["succeeded"])
    expect(calls.smtp[0].attachments).toHaveLength(1)
    expect(calls.smtp[0].attachments[0]).toMatchObject({ fileId: "copied-0" })
    expect(calls.smtp[0].attachments[0].bytesBase64).toBeUndefined()
  })

  it("staging refuses a Gmail draft over 25 MB once encoded, naming the limit", async () => {
    // 20 MB of files is about 27 MB once base64-encoded.
    const { bridge } = makeBridge({ provider: "gmail", fileSizes: [10 * MB, 10 * MB] })
    const out = (await runMail({
      exportName: "agentMailReplyPreflight",
      params: { conversationId: "conv-1", attachments: ["src-file-0", "src-file-1"] },
      bridge,
    })) as any
    expect(out.error.code).toBe("MESSAGE_TOO_LARGE")
    expect(out.error.message).toContain("over the 25 MB limit of Gmail")
    expect(out.error.message).not.toMatch(/\b1 MB\b/)
  })

  it("staging refuses a non-Gmail draft over 20 MB, and lets a 14 MB one through to the send", async () => {
    const big = makeBridge({ provider: "imap", fileSizes: [16 * MB] })
    const refused = (await runMail({
      exportName: "agentMailComposePreflight",
      params: { accountId: "account-1", to: ["a@example.com"], attachments: ["src-file-0"] },
      bridge: big.bridge,
    })) as any
    expect(refused.error.code).toBe("MESSAGE_TOO_LARGE")
    expect(refused.error.message).toContain("over the 20 MB limit")

    const ok = makeBridge({ provider: "imap", fileSizes: [14 * MB] })
    const sent = (await runMail({
      exportName: "agentMailReply",
      params: { conversationId: "conv-1", textBody: "Attached.", attachments: ["src-file-0"] },
      bridge: ok.bridge,
    })) as any
    expect(sent.messageId).toBe("<sent@example.com>")
  })

  it("a send over the provider limit is refused before dispatch, recorded as no effect", async () => {
    const { bridge, calls } = makeBridge({ provider: "gmail", fileSizes: [20 * MB] })
    let error: any = null
    try {
      await runMail({
        exportName: "agentMailReply",
        params: { conversationId: "conv-1", textBody: "x", attachments: ["src-file-0"] },
        bridge,
      })
    } catch (err) {
      error = err
    }
    expect(String(error?.message ?? JSON.stringify(error))).toContain("25 MB limit of Gmail")
    expect(calls.fetches).toHaveLength(0)
    expect(calls.recorded).toEqual(["failed_no_effect"])
  })

  it("a request the host refuses for its body size is no effect, never ambiguous", async () => {
    const { bridge, calls } = makeBridge({
      provider: "gmail",
      fileSizes: [2 * MB],
      fetchError: "Request body exceeds 1000000 bytes",
    })
    let error: any = null
    try {
      await runMail({
        exportName: "agentMailReply",
        params: { conversationId: "conv-1", textBody: "x", attachments: ["src-file-0"] },
        bridge,
      })
    } catch (err) {
      error = err
    }
    expect(String(error?.message)).toContain(
      "Request body exceeds 1000000 bytes. Nothing was sent.",
    )
    expect(calls.fetches).toHaveLength(1)
    expect(calls.recorded).toEqual(["failed_no_effect"])
  })
})

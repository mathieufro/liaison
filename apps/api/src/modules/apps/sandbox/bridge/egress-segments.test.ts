// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A body of text and stored-file segments (`ctx.fetch` `{ segments }`) and an SMTP send that
// names its attachments by `fileId`: the host reads the files under the bridge's own RLS context
// and encodes them itself, so a mail with a few MB of attachments is not held to the 1 MB cap
// of a string request body, and its bytes never cross into the sandbox.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { putObject } from "~/infra/storage/object-storage"
import type { BridgeContext } from "~/modules/apps/sandbox/bridge/context"
import { createEgressMethods } from "~/modules/apps/sandbox/bridge/egress"
import { SandboxBridgeTestAccess } from "~/modules/apps/sandbox/bridge/shared"
import { seedFileRow } from "~/seed/factories/files/file-row"
import { seedOrgRow } from "~/seed/factories/org/rows"

const HOST = "gmail.googleapis.com"
const URL_ = `https://${HOST}/upload/gmail/v1/users/me/messages/send?uploadType=multipart`
const ORG = randomUUID()
const FILE = randomUUID()
// 3 MB: three times the cap a string body is held to.
const BYTES = new Uint8Array(Array.from({ length: 3 * 1024 * 1024 }, (_, i) => (i * 31) % 256))

function bridgeCtx(txDb: unknown): BridgeContext {
  return {
    orgId: ORG,
    userId: "00000000-0000-0000-0000-000000000001",
    appName: "mail",
    actorType: "system",
    egress: async () => ({ allowedDomains: [HOST], manifest: { name: "mail" } }),
    callerScopes: [],
    inheritedActor: { actorType: "system" as const },
    manifest: { name: "mail" },
    txDb,
    resolveCredentials: async () => ({}),
  } as unknown as BridgeContext
}

beforeAll(async () => {
  await seedOrgRow({ id: ORG, name: "Segments Org", slug: `sg-${ORG.slice(0, 8)}` })
  const key = `orgs/${ORG}/mail/outbound_staging/${FILE}/report.pdf`
  await putObject({ key, body: BYTES, contentType: "application/pdf" })
  await seedFileRow({
    id: FILE,
    orgId: ORG,
    app: "mail",
    entityType: "outbound_staging",
    entityId: randomUUID(),
    filename: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: BYTES.byteLength,
    storageKey: key,
  })
})

afterEach(() => {
  SandboxBridgeTestAccess.setFetch(null)
  SandboxBridgeTestAccess.setFetchInterceptsHost(null)
  SandboxBridgeTestAccess.setSmtpSend(null)
})

afterAll(async () => {
  await sql`DELETE FROM kernel.files WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.organizations WHERE id = ${ORG}`
})

describe("host-assembled mail bodies", () => {
  it("a segments body carries a 3 MB stored file as folded base64, with the app's Content-Type", async () => {
    const seen: Array<{ body: Uint8Array; headers: Record<string, string> }> = []
    SandboxBridgeTestAccess.setFetchInterceptsHost((h) => h === HOST)
    SandboxBridgeTestAccess.setFetch((async (_url: string, init?: RequestInit) => {
      seen.push({
        body: new Uint8Array(init?.body as Uint8Array),
        headers: { ...((init?.headers ?? {}) as Record<string, string>) },
      })
      return new Response('{"id":"m1","threadId":"t1"}', { status: 200 })
    }) as unknown as typeof fetch)

    const out = await withPrivilegedDb(ORG, "test:segments", async (tx) =>
      JSON.parse(
        await createEgressMethods(bridgeCtx(tx)).fetch(
          URL_,
          JSON.stringify({
            method: "POST",
            headers: { "Content-Type": "multipart/related; boundary=b1" },
            body: {
              segments: [
                { text: "--b1\r\nContent-Type: message/rfc822\r\n\r\nSubject: x\r\n\r\n" },
                { fileId: FILE, encoding: "base64" },
                { text: "\r\n--b1--\r\n" },
              ],
            },
          }),
        ),
      ),
    )
    expect(out.status).toBe(200)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.headers["Content-Type"]).toBe("multipart/related; boundary=b1")
    const folded = Buffer.from(BYTES)
      .toString("base64")
      .replace(/(.{76})/g, "$1\r\n")
    expect(Buffer.from(seen[0]!.body).toString()).toBe(
      `--b1\r\nContent-Type: message/rfc822\r\n\r\nSubject: x\r\n\r\n${folded}\r\n--b1--\r\n`,
    )
  })

  it("a string body over 1 MB is still refused before anything leaves", async () => {
    let called = false
    SandboxBridgeTestAccess.setFetchInterceptsHost((h) => h === HOST)
    SandboxBridgeTestAccess.setFetch((async () => {
      called = true
      return new Response("{}", { status: 200 })
    }) as unknown as typeof fetch)
    await expect(
      withPrivilegedDb(ORG, "test:segments-cap", (tx) =>
        createEgressMethods(bridgeCtx(tx)).fetch(
          URL_,
          JSON.stringify({ method: "POST", body: "x".repeat(1_000_001) }),
        ),
      ),
    ).rejects.toThrow("Request body exceeds 1000000 bytes")
    expect(called).toBe(false)
  })

  it("an SMTP send's attachment named by fileId reaches the transport as its bytes", async () => {
    const sent: any[] = []
    SandboxBridgeTestAccess.setSmtpSend(async (_c, _i, message) => {
      sent.push(message)
      return { messageId: "<m@x>", deliveryState: "delivered" }
    })
    await withPrivilegedDb(ORG, "test:segments-smtp", (tx) =>
      createEgressMethods(bridgeCtx(tx)).smtp_send(
        "imap",
        "support@acme.example",
        JSON.stringify({
          from: "support@acme.example",
          to: ["customer@example.com"],
          subject: "Report",
          textBody: "Attached.",
          attachments: [{ fileId: FILE, filename: "report.pdf", mimeType: "application/pdf" }],
        }),
      ),
    )
    expect(sent).toHaveLength(1)
    expect(sent[0].attachments[0].filename).toBe("report.pdf")
    expect(
      Buffer.from(sent[0].attachments[0].bytesBase64, "base64").equals(Buffer.from(BYTES)),
    ).toBe(true)
  })
})

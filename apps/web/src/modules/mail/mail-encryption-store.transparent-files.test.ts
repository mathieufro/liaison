// SPDX-License-Identifier: FSL-1.1-ALv2
// Making a private mailbox transparent: an attachment's content key (`ck`) and
// field key (`fk`) go in the multipart body with its bytes, never in the URL
// (request lines end up in access logs and proxies).
import { describe, expect, test, vi } from "vitest"

const CK = "Q0tfY29udGVudC1rZXk+/="
const FK = "RktfZmllbGQta2V5+/="
const FILE_ID = "11111111-1111-4111-8111-111111111111"

vi.mock("~/modules/mailbox/mailbox-store", () => ({ mailboxCryptoClient: () => ({}) }))
vi.mock("~/modules/mailbox/attachment-opener", () => ({
  createAttachmentOpener: () => async () => [{ bytesBase64: "JVBERgB/", fieldKey: FK }],
}))

import { makeMailboxTransparent } from "./mail-encryption-store"

describe("makeMailboxTransparent: attachments", () => {
  test("posts ck, fk and the bytes as a multipart form to a URL without a query", async () => {
    const posts: Array<{ path: string; body: unknown }> = []
    let pendingFiles = 1
    function answer(path: string): unknown {
      if (path.includes("/pending?entity=files") && pendingFiles-- > 0) {
        return { items: [{ id: FILE_ID }], next: null }
      }
      if (path.includes("/pending")) return { items: [], next: null }
      if (path === `/files/${FILE_ID}/metadata`) {
        return { encryption: { contentKeyWrappedBase64: CK } }
      }
      return { remaining: 0 }
    }
    const api = {
      get: async <T>(path: string): Promise<T> => answer(path) as T,
      post: async <T>(path: string, body?: unknown): Promise<T> => {
        posts.push({ path, body })
        if (path.endsWith("/finish")) return { done: true, remaining: 0 } as T
        if (path.includes("/files/")) return { resealed: true } as T
        return {} as T
      },
      rawGet: async () => new Response(new Uint8Array([1, 2, 3])),
    }

    const result = await makeMailboxTransparent(api, "acc-1")

    expect(result).toEqual({ done: true, converted: 1, failed: 0, remaining: 0 })
    const upload = posts.find((p) => p.path.includes("/files/"))
    expect(upload?.path).toBe(
      `/mailbox/encryption/accounts/acc-1/make-transparent/files/${FILE_ID}`,
    )
    expect(upload?.path).not.toContain("?")
    for (const p of posts) {
      expect(p.path).not.toContain(CK)
      expect(p.path).not.toContain(FK)
      expect(p.path).not.toContain(encodeURIComponent(CK))
      expect(p.path).not.toContain(encodeURIComponent(FK))
    }
    const form = upload?.body
    expect(form).toBeInstanceOf(FormData)
    const fields = form as FormData
    expect(fields.get("ck")).toBe(CK)
    expect(fields.get("fk")).toBe(FK)
    const file = fields.get("file")
    expect(file).toBeInstanceOf(Blob)
    expect(new Uint8Array(await (file as Blob).arrayBuffer())).toEqual(
      new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x7f]),
    )
  })
})

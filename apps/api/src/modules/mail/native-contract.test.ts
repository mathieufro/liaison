// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The mail module's member routes are in the native contract (all but the
// image proxy, which answers bytes and is registered with the files contract).
import { describe, expect, test } from "bun:test"
import { declaredStatuses, nativeRouteContract, nativeRouteContracts } from "~/lib/native-contract"
import {
  composeCheckBody,
  searchConversationsBody,
  sendDraftBody,
  updateDraftBody,
} from "~/modules/mail/native-contract"

const ROUTES = [
  ["GET", "/api/mail/providers", "listMailProviders"],
  ["PATCH", "/api/mail/providers/:providerId", "setMailProviderEnabled"],
  ["GET", "/api/mail/conversations", "listMailConversations"],
  ["POST", "/api/mail/conversations/search", "searchMailConversations"],
  ["GET", "/api/mail/conversations/:id", "getMailConversation"],
  ["PATCH", "/api/mail/conversations/:id", "updateMailConversation"],
  ["POST", "/api/mail/accounts/:id/sync", "syncMailAccount"],
  ["GET", "/api/mail/accounts/:id/sync-status", "getMailAccountSyncStatus"],
  ["PATCH", "/api/mail/accounts/:id", "setMailAccountVisibility"],
  ["GET", "/api/mail/accounts", "listMailAccounts"],
  ["GET", "/api/mail/accounts/:id/assignees", "listMailAccountAssignees"],
  ["POST", "/api/mail/accounts/:id/image-preferences", "allowMailSenderImages"],
  ["GET", "/api/mail/drafts", "listMailDrafts"],
  ["GET", "/api/mail/drafts/:id", "getMailDraft"],
  ["POST", "/api/mail/drafts", "createMailDraft"],
  ["PATCH", "/api/mail/drafts/:id", "updateMailDraft"],
  ["DELETE", "/api/mail/drafts/:id", "deleteMailDraft"],
  ["POST", "/api/mail/drafts/:id/send", "sendMailDraft"],
  ["POST", "/api/mail/compose-check", "checkMailCompose"],
  ["GET", "/api/mail/image-proxy", "getMailProxiedImage"],
] as const

const UUID = "6f1d2c1e-6f3a-4c5e-9b0a-1a2b3c4d5e6f"

describe("mail native contract", () => {
  test("registers every member route of the mail module, bearer, answering 200", () => {
    for (const [method, path, operationId] of ROUTES) {
      const contract = nativeRouteContract(method, path)
      expect(contract?.operationId).toBe(operationId)
      expect(contract?.auth).toBe("bearer")
      expect(contract && declaredStatuses(contract)).toEqual([200])
    }
    const registered = nativeRouteContracts().filter((c) => c.path.startsWith("/api/mail/"))
    expect(registered.map((c) => `${c.method} ${c.path}`).sort()).toEqual(
      ROUTES.map(([m, p]) => `${m} ${p}`).sort(),
    )
  })

  test("the image proxy answers image bytes, not the envelope", () => {
    const proxy = nativeRouteContract("GET", "/api/mail/image-proxy")
    expect(proxy?.response).toBeNull()
    expect(proxy?.binaryResponse?.contentType).toEqual(["image/*"])
    expect(proxy?.query?.safeParse({ url: "https://example.com/a.png" }).success).toBe(true)
    expect(proxy?.query?.safeParse({}).success).toBe(false)
  })

  test("the conversation list declares its cursor meta exactly", () => {
    const meta = nativeRouteContract("GET", "/api/mail/conversations")?.meta
    expect(meta?.safeParse({ limit: 25, total: 3, nextCursor: null }).success).toBe(true)
    expect(meta?.safeParse({ limit: 25, total: 3 }).success).toBe(false)
  })

  test("send declares the refusals the apps act on", () => {
    const send = nativeRouteContract("POST", "/api/mail/drafts/:id/send")
    expect(send?.errors?.[409]).toContain("mail_send_outcome_unknown")
    expect(send?.errors?.[409]).toContain("mail_send_in_progress")
    expect(send?.requestBody).toBe(sendDraftBody)
  })

  test("a draft's sealed fields are base64 and its key id a byte", () => {
    expect(updateDraftBody.safeParse({ bodyCiphertext: "aGVsbG8=", encKeyId: 3 }).success).toBe(
      true,
    )
    expect(updateDraftBody.safeParse({ bodyCiphertext: "not base64!" }).success).toBe(false)
    expect(updateDraftBody.safeParse({ encKeyId: 256 }).success).toBe(false)
  })

  test("search takes text or message ids, never both", () => {
    expect(searchConversationsBody.safeParse({ query: "x", accountIds: [UUID] }).success).toBe(true)
    expect(
      searchConversationsBody.safeParse({ messageIds: [UUID], accountIds: [UUID] }).success,
    ).toBe(true)
    expect(
      searchConversationsBody.safeParse({ query: "x", messageIds: [UUID], accountIds: [UUID] })
        .success,
    ).toBe(false)
    expect(searchConversationsBody.safeParse({ accountIds: [UUID] }).success).toBe(false)
  })

  test("compose-check defaults absent recipient fields to empty", () => {
    expect(composeCheckBody.parse({ to: ["a@example.com"] })).toEqual({
      to: ["a@example.com"],
      cc: [],
      bcc: [],
    })
  })
})

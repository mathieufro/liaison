// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The company page's writes over HTTP, as the native apps call them: change a
// company, link and unlink its people, and the client-access panel's invite,
// share, remove, end and restore. Each answer is checked against the native
// contract under NODE_ENV=test (lib/native-contract.ts), so a handler change the
// apps would see fails here.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { app } from "~/app"
import { sql } from "~/db"
import { schemaRef } from "~/db/schema-ref"
import { createSession } from "~/modules/auth/auth"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import {
  createDoorWorld,
  type DoorWorld,
  dropDoorWorld,
} from "~/tests/security/portal-doors/fixture"

let w: DoorWorld
let token: string

beforeAll(async () => {
  await acquireTestLock()
  w = await createDoorWorld()
  token = (await createSession(w.admin.userId, w.orgId)).accessToken
})

afterAll(async () => {
  // The people this file made (a resolved contact, an invited guest) are owned by the world's
  // admin, whom the world's drop deletes before its contacts: remove them first.
  const k = (table: string) => `"${schemaRef("kernel")}".${table}`
  const mine = "%@panel.example.com"
  await sql.unsafe(
    `DELETE FROM ${k("portal_people")} WHERE org_id = $1
       AND user_id IN (SELECT id FROM ${k("users")} WHERE org_id = $1 AND email LIKE $2)`,
    [w.orgId, mine],
  )
  await sql.unsafe(`DELETE FROM ${k("contacts")} WHERE org_id = $1 AND email LIKE $2`, [
    w.orgId,
    mine,
  ])
  await dropDoorWorld(w)
  await releaseTestLock()
})

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

describe("a company's page", () => {
  it("changes a company, then links and unlinks a person", async () => {
    const patched = await call("PATCH", `/api/contacts/companies/${w.companyA}`, {
      description: "Glassworks in the north.",
    })
    expect(patched.status).toBe(200)
    expect(((await patched.json()) as { data: { description: string } }).data.description).toBe(
      "Glassworks in the north.",
    )

    const tag = crypto.randomUUID().slice(0, 8)
    const resolved = await call("POST", "/api/contacts/resolve", {
      email: `buyer-${tag}@panel.example.com`,
      name: `Buyer ${tag}`,
    })
    expect(resolved.status).toBe(200)
    const contactId = ((await resolved.json()) as { data: { id: string } }).data.id

    const linked = await call("POST", `/api/contacts/companies/${w.companyA}/contacts`, {
      contactIds: [contactId],
    })
    expect(linked.status).toBe(200)
    expect(((await linked.json()) as { data: { linked: string[] } }).data.linked).toEqual([
      contactId,
    ])

    const unlinked = await call("POST", `/api/contacts/companies/${w.companyA}/contacts/remove`, {
      contactIds: [contactId],
    })
    expect(unlinked.status).toBe(200)
    expect(((await unlinked.json()) as { data: { unlinked: string[] } }).data.unlinked).toEqual([
      contactId,
    ])
  })
})

describe("the client-access panel", () => {
  const portal = () => `/api/contacts/companies/${w.companyA}/portal`

  it("invites a person, shares the invoices, removes the person", async () => {
    const tag = crypto.randomUUID().slice(0, 8)
    const invited = await call("POST", `${portal()}/invite`, {
      email: `guest-${tag}@panel.example.com`,
      name: `Guest ${tag}`,
    })
    expect(invited.status).toBe(200)
    const person = ((await invited.json()) as { data: { userId: string } }).data

    const shared = await call("POST", `${portal()}/shares`, { kind: "invoices", open: true })
    expect(shared.status).toBe(200)
    expect(((await shared.json()) as { data: { kind: string } }).data.kind).toBe("invoices")

    const removed = await call("POST", `${portal()}/people/${person.userId}/remove`)
    expect(removed.status).toBe(200)
    expect(((await removed.json()) as { data: { userId: string } }).data.userId).toBe(person.userId)
  })

  it("ends the company's access, then restores it", async () => {
    const base = `/api/contacts/companies/${w.companyB}/portal`
    const ended = await call("POST", `${base}/end`, { reason: "Contract over" })
    expect(ended.status).toBe(200)
    const restored = await call("POST", `${base}/restore`)
    expect(restored.status).toBe(200)
    expect(((await restored.json()) as { data: { people: number } }).data.people).toBeGreaterThan(0)
  })
})

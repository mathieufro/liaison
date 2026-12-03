// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A contact merge, under the real liaison_rls role, carries what a client was
// sent about the merged-away contact to the survivor: an open signing link
// (`kernel.client_actions`) names the survivor instead of nobody (the source's
// foreign key used to empty it), and the source's portal account follows the
// survivor instead of pointing at a deleted contact.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { type RlsClient, sql } from "~/db"
import { type UserContext, withRlsContext } from "~/db/rls"
import { mergeContactsWithMailReferences } from "~/modules/contacts/service"
import { insertSql, type RowValue } from "~/seed/factories/org/test-rows"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const ORG_ID = crypto.randomUUID()
const ANNA = crypto.randomUUID()
const CLIENT_USER = crypto.randomUUID()
const COMPANY = crypto.randomUUID()
const tag = ORG_ID.slice(0, 8)

const SCOPES = [
  "kernel:contacts:read",
  "kernel:contacts:write",
  "kernel:companies:read",
  "kernel:companies:write",
]
const anna: UserContext = {
  actorType: "user",
  userId: ANNA,
  orgId: ORG_ID,
  scopes: SCOPES,
  dimensionGrants: {},
}
const asAnna = <T>(fn: (tx: RlsClient) => Promise<T>) => withRlsContext(anna, fn)
const insert = (table: string, rows: Record<string, RowValue> | Record<string, RowValue>[]) =>
  sql.unsafe(insertSql(table, rows))

let seq = 0
async function contact(): Promise<string> {
  const id = crypto.randomUUID()
  seq += 1
  await insert("kernel.contacts", {
    id,
    org_id: ORG_ID,
    handle: `@mca-${id.slice(0, 8)}`,
    email: `signer-${seq}-${id.slice(0, 6)}@client.example`,
    name: "Jeanne Signer",
    org_access: "editor",
    created_by: ANNA,
    company_id: COMPANY,
  })
  return id
}

/** An open signing link sent to this contact. */
async function openLink(contactId: string): Promise<string> {
  const id = crypto.randomUUID()
  await insert("kernel.client_actions", {
    id,
    org_id: ORG_ID,
    group_id: crypto.randomUUID(),
    kind: "sign",
    target_app: "agreements",
    target_type: "agreement",
    target_id: crypto.randomUUID(),
    target_sha256: "a".repeat(64),
    company_id: COMPANY,
    contact_id: contactId,
    invited_email: `signer-${id.slice(0, 6)}@client.example`,
    invited_name: "Jeanne Signer",
    expires_at: new Date(Date.now() + 14 * 86_400_000).toISOString(),
    sent_at: new Date().toISOString(),
    created_by_user_id: ANNA,
  })
  return id
}

beforeAll(async () => {
  await acquireTestLock()
  await insert("kernel.organizations", { id: ORG_ID, name: "Merge links", slug: `mca-${tag}` })
  await insert("kernel.users", {
    id: ANNA,
    org_id: ORG_ID,
    email: `${ANNA.slice(0, 8)}@team.example`,
    name: "Anna Merge",
    status: "active",
    password_hash: "x",
    user_type: "member",
    company_id: null,
  })
  for (const scope of SCOPES)
    await insert("kernel.user_scope_grants", { user_id: ANNA, org_id: ORG_ID, scope })
  await insert("kernel.companies", {
    id: COMPANY,
    org_id: ORG_ID,
    name: "Client SARL",
    handle: `client-sarl-${tag}`,
    created_by: ANNA,
  })
  await insert("kernel.users", {
    id: CLIENT_USER,
    org_id: ORG_ID,
    email: `${CLIENT_USER.slice(0, 8)}@client.example`,
    name: "Jeanne Signer",
    status: "active",
    password_hash: "x",
    user_type: "external",
    company_id: COMPANY,
  })
}, 60_000)

afterAll(async () => {
  await sql`DELETE FROM kernel.organizations WHERE id = ${ORG_ID}`.catch(() => undefined)
  await releaseTestLock()
})

describe("a contact merge carries the client's links and portal account to the survivor", () => {
  it("an open signing link and the portal account of the merged-away contact name the survivor", async () => {
    const source = await contact()
    const target = await contact()
    const link = await openLink(source)
    await insert("kernel.portal_people", {
      user_id: CLIENT_USER,
      org_id: ORG_ID,
      company_id: COMPANY,
      contact_id: source,
      invited_by_user_id: ANNA,
    })

    await asAnna((tx) =>
      mergeContactsWithMailReferences(tx, {
        orgId: ORG_ID,
        userId: ANNA,
        sourceId: source,
        targetId: target,
      }),
    )

    const [action] = await sql`
      SELECT contact_id::text AS contact_id, revoked_at FROM kernel.client_actions WHERE id = ${link}`
    expect(action.contact_id).toBe(target)
    expect(action.revoked_at).toBeNull()
    const [person] = await sql`
      SELECT contact_id::text AS contact_id, removed_at FROM kernel.portal_people
       WHERE user_id = ${CLIENT_USER}`
    expect(person.contact_id).toBe(target)
    expect(person.removed_at).toBeNull()
  })
})

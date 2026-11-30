// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The world of `phone-push-sign-in` (links.yaml): a phone's push delivery (its push token row and
// its receipt credential) to the sign-in it registered under (`session_family_id`). One person
// signed in twice in native mode, each sign-in with a phone registered for push. The reading is
// what each phone reaches through the product: its receipt credential still verifies
// (`verifyDeviceCredential`, what POST /api/notifications/receipts checks) and its push row is still
// there (what the sender delivers to), pointing at its sign-in. `outsider` holds a credential that
// was never issued.

import { randomBytes } from "node:crypto"
import { app } from "~/app"
import { sql } from "~/db/connection"
import { schemaRef } from "~/db/schema-ref"
import { hashToken } from "~/lib/crypto"
import { NATIVE_MODE_HEADER, REFRESH_TOKEN_HEADER } from "~/lib/response"
import { createSession } from "~/modules/auth/auth"
import { verifyDeviceCredential } from "~/modules/notifications/devices"
import * as minimal from "~/seed/tiers/minimal"
import type { Reading, Sight } from "./classes"

const K = () => sql(schemaRef("kernel"))
const NATIVE = { "Content-Type": "application/json", [NATIVE_MODE_HEADER]: "1" }

interface Phone {
  accessToken: string
  refreshToken: string
  deviceId: string
  credential: string
  familyId: string
}

async function familyOf(refreshToken: string): Promise<string> {
  const [row] = await sql<{ family: string }[]>`
    SELECT COALESCE(family_id, id)::text AS family FROM ${K()}.sessions
    WHERE refresh_token_hash = ${hashToken(refreshToken)}`
  if (!row) throw new Error("push-family world: the sign-in has no session row")
  return row.family
}

export class PushFamilyCase {
  phone!: Phone
  otherPhone!: Phone
  constructor(readonly orgId: string) {}

  async build(): Promise<this> {
    const person = await minimal.person(this.orgId)
    this.phone = await this.signInWithPhone(person.id)
    this.otherPhone = await this.signInWithPhone(person.id)
    return this
  }

  private async signInWithPhone(userId: string): Promise<Phone> {
    const pair = await createSession(userId, this.orgId)
    const res = await app.request("/api/push/tokens", {
      method: "POST",
      headers: { ...NATIVE, Authorization: `Bearer ${pair.accessToken}` },
      body: JSON.stringify({
        platform: "ios",
        token: `apns-${randomBytes(8).toString("hex")}`,
        app: "native",
      }),
    })
    if (res.status !== 201) throw new Error(`push-family world: register answered ${res.status}`)
    const { data } = (await res.json()) as { data: { id: string; receiptCredential: string } }
    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      deviceId: data.id,
      credential: data.receiptCredential,
      familyId: await familyOf(pair.refreshToken),
    }
  }

  private async sightOf(credential: string, deviceId: string | null): Promise<Sight> {
    const device = await verifyDeviceCredential(credential)
    const [row] = deviceId
      ? await sql<{ family: string | null }[]>`
          SELECT session_family_id::text AS family FROM ${K()}.push_tokens WHERE id = ${deviceId}`
      : []
    if (!device || !row) return { visible: false }
    return { visible: true, points: row.family }
  }

  async read(): Promise<Reading> {
    return {
      phone: await this.sightOf(this.phone.credential, this.phone.deviceId),
      otherPhone: await this.sightOf(this.otherPhone.credential, this.otherPhone.deviceId),
      outsider: await this.sightOf(`lnr_${randomBytes(24).toString("base64url")}`, null),
    }
  }

  /** The phone's sign-in ends: the app signs out in native mode (POST /api/auth/logout). */
  async signOutPhone(): Promise<void> {
    const res = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { ...NATIVE, [REFRESH_TOKEN_HEADER]: this.phone.refreshToken },
      body: "{}",
    })
    if (res.status !== 200) throw new Error(`push-family world: logout answered ${res.status}`)
  }

  /** Session rows left of the phone's sign-in. */
  async phoneSessions(): Promise<number> {
    const [row] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ${K()}.sessions
      WHERE family_id::text = ${this.phone.familyId} OR id::text = ${this.phone.familyId}`
    return row?.n ?? 0
  }
}

// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A PASSWORD CHANGE, A PASSWORD RESET OR A DEACTIVATION ENDS THE PERSON'S PUSH
// DELIVERY.
//
// A registered phone token or browser Web Push endpoint is where the person's
// notifications go, and a push body carries a preview of the message. It is not
// a sign-in session, so ending every session does not touch it: a device that
// someone else registered while they had the account would keep receiving the
// person's message previews after the password was changed. So every phone
// token goes, every browser profile loses its Web Push endpoint (the profile
// row stays, as one with in-tab notifications only), and every receipt
// credential is revoked, in the same transaction as the sessions. The person's
// own devices register again: the phone app at its next launch, a browser when
// notifications are turned on again in its settings.

import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm"
import type { PrivilegedDb } from "~/db"
import {
  browserPushSubscriptions,
  notificationDeviceCredentials,
  pushTokens,
  sessions,
} from "~/db/schema/kernel"

/**
 * Removes every push delivery registration of `userId`. Run it inside the
 * transaction that ends the person's sessions. Answers how many phone tokens
 * and browser endpoints it removed.
 */
export async function removeAllPushDeliveryForUser(
  tx: PrivilegedDb,
  userId: string,
): Promise<{ phones: number; browsers: number }> {
  const phones = await tx
    .delete(pushTokens)
    .where(eq(pushTokens.userId, userId))
    .returning({ id: pushTokens.id })
  const browsers = await tx
    .update(browserPushSubscriptions)
    .set({ endpoint: null, p256dh: null, auth: null })
    .where(
      and(
        eq(browserPushSubscriptions.userId, userId),
        isNotNull(browserPushSubscriptions.endpoint),
      ),
    )
    .returning({ id: browserPushSubscriptions.id })
  await tx
    .update(notificationDeviceCredentials)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(notificationDeviceCredentials.userId, userId),
        isNull(notificationDeviceCredentials.revokedAt),
      ),
    )
  return { phones: phones.length, browsers: browsers.length }
}

/**
 * A SIGN-IN THAT ENDS TAKES ITS PHONE'S PUSH DELIVERY WITH IT (S18).
 *
 * A phone registers its token under the sign-in it holds: the row records the
 * session family (`session_family_id`, the refresh chain of that one sign-in)
 * and so does the device's receipt credential. When that family ends, by a
 * sign-out or because a spent refresh token came back (reuse: the whole family
 * is revoked), the app no longer has a session to DELETE its row with. Left in
 * place, the row would keep putting the person's notifications on a phone
 * that is signed out. So the rows of that family go, and every receipt
 * credential of that family (or of a device row just deleted) is revoked, in
 * the transaction that ends the family. Scoped to the family, never the user:
 * the person's other phones and browsers are other sign-ins and keep theirs.
 *
 * An iPhone's VoIP row (`kind = 'voip'`, the ring token) goes with its alert
 * row in every delete here: it records the same family, and its
 * `paired_token_id` cascades from the alert row (0365), so a signed-out phone
 * never rings even when the VoIP row named no family of its own.
 */
export async function removePushDeliveryForFamily(
  tx: PrivilegedDb,
  family: { userId: string; familyId: string },
): Promise<{ phones: number }> {
  const phones = await tx
    .delete(pushTokens)
    .where(
      and(eq(pushTokens.userId, family.userId), eq(pushTokens.sessionFamilyId, family.familyId)),
    )
    .returning({ id: pushTokens.id })
  const deviceIds = phones.map((p) => p.id)
  await tx
    .update(notificationDeviceCredentials)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(notificationDeviceCredentials.userId, family.userId),
        isNull(notificationDeviceCredentials.revokedAt),
        deviceIds.length > 0
          ? or(
              eq(notificationDeviceCredentials.sessionFamilyId, family.familyId),
              inArray(notificationDeviceCredentials.deviceId, deviceIds),
            )
          : eq(notificationDeviceCredentials.sessionFamilyId, family.familyId),
      ),
    )
  return { phones: phones.length }
}

/**
 * True while some session row of `familyId` (the column a push row or a
 * credential records) still exists for `userId`. A row from before rotation
 * lineage has no `family_id` and is its own family, so its id counts too.
 */
function familyLives(userId: SQL | string, familyId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions.userId} = ${userId} AND (${sessions.familyId} = ${familyId} OR ${sessions.id} = ${familyId}))`
}

/**
 * A SIGN-IN THAT ENDS WITHOUT A SIGN-OUT TAKES ITS PHONE'S PUSH DELIVERY TOO
 * (S18). A family ends not only by a sign-out or a reuse revocation (which name
 * it, removePushDeliveryForFamily) but also by losing its last session row: the
 * session cap evicts it at another sign-in, it expires (at a refresh, at a
 * sign-in or in the daily sweep), or a refresh finds the account inactive or
 * the portal closed. None of those paths knows a phone was on it, so this
 * removes every push row of `userId` whose family has no session left, and
 * revokes the receipt credentials of those families and of the rows removed.
 * Rows with no family (registered before 0364, or by a bearer with no
 * session) are left alone: nothing says which sign-in they belong to. Run it
 * in the transaction that deleted the sessions, after the deletes.
 */
export async function removePushDeliveryOfEndedFamilies(
  tx: PrivilegedDb,
  userId: string,
): Promise<{ phones: number }> {
  const phones = await tx
    .delete(pushTokens)
    .where(
      and(
        eq(pushTokens.userId, userId),
        isNotNull(pushTokens.sessionFamilyId),
        sql`NOT ${familyLives(userId, sql`${pushTokens.sessionFamilyId}`)}`,
      ),
    )
    .returning({ id: pushTokens.id })
  const deviceIds = phones.map((p) => p.id)
  const endedFamily = and(
    isNotNull(notificationDeviceCredentials.sessionFamilyId),
    sql`NOT ${familyLives(userId, sql`${notificationDeviceCredentials.sessionFamilyId}`)}`,
  )
  await tx
    .update(notificationDeviceCredentials)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(notificationDeviceCredentials.userId, userId),
        isNull(notificationDeviceCredentials.revokedAt),
        deviceIds.length > 0
          ? or(endedFamily, inArray(notificationDeviceCredentials.deviceId, deviceIds))
          : endedFamily,
      ),
    )
  return { phones: phones.length }
}

/**
 * The daily sweep's half of removePushDeliveryOfEndedFamilies, over every
 * user: the expired-session sweep ends families nobody refreshed, and their
 * phones are exactly the ones whose app is never reopened to unregister.
 * `extra` narrows each statement (the sweep's org filter), given the table's
 * org column. Run it after the sessions are deleted.
 */
export async function sweepPushDeliveryOfEndedFamilies(
  db: PrivilegedDb,
  extra?: (orgIdColumn: SQLWrapper) => SQL,
): Promise<{ phones: number; credentials: number }> {
  const phones = await db
    .delete(pushTokens)
    .where(
      and(
        isNotNull(pushTokens.sessionFamilyId),
        sql`NOT ${familyLives(sql`${pushTokens.userId}`, sql`${pushTokens.sessionFamilyId}`)}`,
        extra?.(pushTokens.orgId),
      ),
    )
    .returning({ id: pushTokens.id, userId: pushTokens.userId })
  const credentials = await db
    .update(notificationDeviceCredentials)
    .set({ revokedAt: new Date() })
    .where(
      and(
        isNull(notificationDeviceCredentials.revokedAt),
        or(
          and(
            isNotNull(notificationDeviceCredentials.sessionFamilyId),
            sql`NOT ${familyLives(
              sql`${notificationDeviceCredentials.userId}`,
              sql`${notificationDeviceCredentials.sessionFamilyId}`,
            )}`,
          ),
          phones.length > 0
            ? inArray(
                notificationDeviceCredentials.deviceId,
                phones.map((p) => p.id),
              )
            : undefined,
        ),
        extra?.(notificationDeviceCredentials.orgId),
      ),
    )
    .returning({ id: notificationDeviceCredentials.id })
  return { phones: phones.length, credentials: credentials.length }
}

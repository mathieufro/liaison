// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Roles and role memberships are cluster wide. Two tests that replay the
 * migrations, each into a scratch database of its own, still write the same
 * role rows (`ALTER ROLE liaison_admin`, the request login's memberships), and
 * Postgres refuses the second writer with "tuple concurrently updated". An
 * advisory lock only counts within one database, so this one is taken in the
 * server's `postgres` maintenance database, which every test process shares:
 * one replay at a time on the cluster.
 *
 * The lock also hands the cluster back as it found it. A replay that stops
 * before a later migration (a journal cut at 0309, say) takes back memberships
 * that only that later migration grants: the request login split (0178) strips
 * the request login down to liaison_rls, and liaison_portal (0317) never comes
 * back. Every membership of the kind that split takes back
 * (`strippedByRequestLoginSplit`) that existed when the lock was taken and is
 * missing when `fn` ends is granted again before the lock is let go, so no test
 * outside the lock ever sees a replay's strip. Nothing else is restored: a later
 * migration's deliberate revoke stays revoked. Each re-grant is logged, so a
 * restore that hides a real revoke shows in the test output. Memberships `fn`
 * added stay its own to remove (its scratch login's, say), and one it revokes
 * goes with the role it drops in the same `fn`.
 */
import postgres from "postgres"
import { advisoryLockKey } from "~/db/advisory-lock"
import {
  keepClusterRoleMemberships,
  type RoleMembership,
  strippedByRequestLoginSplit,
} from "../../../test-support/role-memberships"

const KEY = String(advisoryLockKey("tests:role-catalog-writes"))

async function restoreLogged(restore: () => Promise<RoleMembership[]>): Promise<void> {
  const restored = await restore()
  if (restored.length > 0) {
    console.warn(
      `role-catalog lock: re-granted ${restored.length} membership(s) a replay took back: ${restored
        .map((m) => `${m.role} -> ${m.member}`)
        .join(", ")}`,
    )
  }
}

/** Run `fn` holding the cluster's role-catalog lock. `serverUrl`: any database on the server, as a superuser. */
export async function withRoleCatalogLock<T>(
  serverUrl: string | URL,
  fn: () => Promise<T>,
): Promise<T> {
  const url = new URL(serverUrl.toString())
  url.pathname = "/postgres"
  const sql = postgres(url.toString(), { max: 1, onnotice: () => {} })
  try {
    await sql`SELECT pg_advisory_lock(${KEY}::bigint)`
    const restore = await keepClusterRoleMemberships(sql, strippedByRequestLoginSplit)
    let result: T
    try {
      result = await fn()
    } catch (err) {
      // The restore still runs, but its own failure never replaces fn's error.
      await restoreLogged(restore).catch((restoreError: unknown) => {
        if (err instanceof Error) Object.assign(err, { restoreError })
      })
      throw err
    }
    await restoreLogged(restore)
    return result
  } finally {
    await sql`SELECT pg_advisory_unlock(${KEY}::bigint)`.catch(() => {})
    await sql.end({ timeout: 5 })
  }
}

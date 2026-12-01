// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Regression test for the route-test-setup advisory-lock hang.
 *
 * `acquireDbLock` (route-test-setup.ts) runs `SELECT pg_advisory_lock(...)`
 * on a bare reserved connection to serialise file-level TRUNCATE/bootstrap
 * across the whole bun:test process. A session-level advisory lock held by a
 * crashed/killed run is never released automatically, so a fresh acquire on
 * the same key used to hang FOREVER with no timeout and no log line -- none
 * of withPrivilegedDb's / withRlsContext's DbAcquireTimeoutError protection
 * applies to a bare query like this. `acquireAdvisoryLock` bounds that wait.
 *
 * This test deliberately talks to the DB directly with its OWN lock id,
 * never touching route-test-setup's shared module-level mutex/lock id, so it
 * cannot interfere with other files' beforeAll/afterAll serialisation.
 */
import { afterAll, describe, expect, it } from "bun:test"
import postgres from "postgres"
import { DbAcquireTimeoutError } from "~/db/acquire-timeout"
import { env } from "~/lib/env"
import { acquireAdvisoryLock } from "~/tests/route-test-setup"

// Distinct from ROUTE_TEST_LOCK_ID in route-test-setup.ts and from any other
// lock id used elsewhere in the suite. Each test below uses its own id: once
// a `waiter` connection is abandoned mid pg_advisory_lock (the poisoned-
// connection case under test), releasing the holder's lock hands the lock to
// that zombied waiter's still in-flight query, not to whoever asks next on
// the same id -- so tests sharing an id would deadlock each other.
const TEST_LOCK_ID_HELD = 9_381_274_999
const TEST_LOCK_ID_FREE = 9_381_275_000

/**
 * A session of its own, never a connection reserved from the main pool. The
 * poisoned waiter can never be queried or released again, and the holder must
 * keep its lock while that waiter's query is in flight, so reserved from the
 * pool they were lost to it for the rest of the bun process: every file after
 * this one in the same process ran on two connections fewer and queued for the
 * rest. Ending the session (below) is what releases both: Postgres drops a
 * session's advisory locks and its in-flight query with the connection.
 */
const session = () => postgres(env.DATABASE_URL, { max: 1, idle_timeout: 0, onnotice: () => {} })

describe("acquireAdvisoryLock", () => {
  const sessions: ReturnType<typeof session>[] = []
  const open = () => {
    const s = session()
    sessions.push(s)
    return s
  }

  afterAll(async () => {
    // Closing each session (not unlocking) drops the held lock and the
    // poisoned waiter's in-flight query together, server side.
    await Promise.all(sessions.map((s) => s.end({ timeout: 0 }).catch(() => {})))
  })

  it("rejects with DbAcquireTimeoutError instead of hanging when another session already holds the lock", async () => {
    // Holds the lock until afterAll ends its session: unlocking it here would
    // hand TEST_LOCK_ID_HELD to the abandoned waiter's still-pending query
    // (exactly the pathology this fix defends against).
    const holder = open()
    await holder`SELECT pg_advisory_lock(${TEST_LOCK_ID_HELD})`

    const waiter = open()
    const start = Date.now()
    await expect(acquireAdvisoryLock(waiter, TEST_LOCK_ID_HELD, 300)).rejects.toThrow(
      DbAcquireTimeoutError,
    )
    const elapsed = Date.now() - start
    // Without the fix, pg_advisory_lock blocks until the holder releases --
    // here that is forever (the holder never unlocks during this test), so
    // any bound well under bun's 60s test timeout proves the fix is live.
    expect(elapsed).toBeLessThan(5_000)
    // `waiter` is poisoned per acquireAdvisoryLock's contract: never query it
    // again; afterAll ends its session.
  })

  it("resolves normally when the lock is free", async () => {
    const conn = open()
    await expect(acquireAdvisoryLock(conn, TEST_LOCK_ID_FREE, 5_000)).resolves.toBeUndefined()
    await conn`SELECT pg_advisory_unlock(${TEST_LOCK_ID_FREE})`
  })
})

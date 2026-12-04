// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `app_mail.accounts.encryption_state`: the mailbox encryption state machine.
//
// What it drives: sync suspension (a personal account that is not `ready`
// fetches no mail), the enrollment banner, and the UI.
//
// What it does NOT drive: Invariant P. The database trigger arms on the
// existence of an active `kernel.user_mailbox_identities` row for the account's
// owner, or on the owner having ever enrolled (so a reset mailbox stays armed
// while it has no keys), never on this column, precisely so that `ready -> blocked` (a legal
// transition on any seal failure) cannot disarm the database guarantee with one
// row update. `blocked` and `paused` accounts stay armed. That is the point:
// "something went wrong" is never a licence to write plaintext.
//
// There is deliberately no path back to `none`. `none` means "this mailbox
// predates the feature"; once a mailbox has entered the regime it never leaves
// it, and a transition table that could return to `none` would hand an operator
// a one-row way out.

import { sql as drizzleSql } from "drizzle-orm"
import { extractRows } from "~/db"
import { quoteIdent } from "~/lib/sql-utils"
import { validateIdentifier } from "~/modules/apps/ddl"

export const ENCRYPTION_STATES = [
  "none",
  "pending_enrollment",
  "ready",
  "blocked",
  "paused",
  // Server-managed encryption: sealed at rest under a per-mailbox data key the
  // server holds (`modules/mailbox-crypto/managed-keys.ts`), so the owner and
  // the owner's agent read it with no browser present. Syncs like `ready`.
  "managed",
] as const

export type EncryptionState = (typeof ENCRYPTION_STATES)[number]

/**
 * What happened, not what to set. Callers name the event; this module owns the
 * resulting state, so no caller can invent a transition by writing the column.
 */
export type EncryptionStateTrigger =
  /** The deploy that introduced the feature reached an existing personal account. */
  | "deploy"
  /** The owner completed enrollment and holds a usable active identity. */
  | "enrolled"
  /** The enrollment grace window elapsed with no enrollment. */
  | "grace_elapsed"
  /** A seal failed, or the owner has no active identity to seal to. */
  | "seal_failed"
  /** Key rotation produced a usable identity for a previously blocked account. */
  | "rotated"
  /**
   * The owner reset their mailbox (forgotten mailbox password): the keyring is
   * gone, so the mailbox is back to waiting for enrollment. It stays in the
   * regime (see `mailbox_invariant_armed`: an owner who ever enrolled stays
   * armed), it only stops fetching until new keys exist.
   */
  | "reset"
  /** The mailbox was put under server-managed encryption (the default mode). */
  | "managed_default"
  /** The owner chose a private (zero-access) mailbox and it was re-sealed. */
  | "made_private"
  /** The owner made a private mailbox transparent and it was re-sealed. */
  | "made_managed"

export interface EncryptionStateTransition {
  from: EncryptionState
  to: EncryptionState
  trigger: EncryptionStateTrigger
}

/**
 * Spec section 4.3, plus the three `reset` edges of the mailbox reset and the
 * five server-managed edges. Nothing else is legal. `reset` leads back to
 * `pending_enrollment`, never to `none`: a reset mailbox is still in the regime.
 */
export const ENCRYPTION_STATE_TRANSITIONS: readonly EncryptionStateTransition[] = [
  { from: "none", to: "pending_enrollment", trigger: "deploy" },
  { from: "pending_enrollment", to: "ready", trigger: "enrolled" },
  { from: "pending_enrollment", to: "paused", trigger: "grace_elapsed" },
  { from: "ready", to: "blocked", trigger: "seal_failed" },
  { from: "blocked", to: "ready", trigger: "rotated" },
  { from: "paused", to: "ready", trigger: "enrolled" },
  { from: "ready", to: "pending_enrollment", trigger: "reset" },
  { from: "blocked", to: "pending_enrollment", trigger: "reset" },
  { from: "paused", to: "pending_enrollment", trigger: "reset" },
  // Server-managed mode. Nothing in this release takes these edges on its own:
  // they exist so a mailbox put in `managed` by the next one is understood.
  { from: "none", to: "managed", trigger: "managed_default" },
  { from: "pending_enrollment", to: "managed", trigger: "managed_default" },
  { from: "paused", to: "managed", trigger: "managed_default" },
  { from: "managed", to: "ready", trigger: "made_private" },
  { from: "ready", to: "managed", trigger: "made_managed" },
]

export class EncryptionStateTransitionError extends Error {
  constructor(
    readonly from: EncryptionState,
    readonly trigger: EncryptionStateTrigger,
  ) {
    super(`Illegal encryption_state transition: "${from}" cannot handle trigger "${trigger}"`)
    this.name = "EncryptionStateTransitionError"
  }
}

/**
 * The next state, or a throw. Never returns the current state unchanged: a
 * trigger that is not legal from `from` is a bug at the call site, not a no-op
 * to swallow, because the states it guards decide whether mail is fetched.
 */
export function nextEncryptionState(
  from: EncryptionState,
  trigger: EncryptionStateTrigger,
): EncryptionState {
  const match = ENCRYPTION_STATE_TRANSITIONS.find((t) => t.from === from && t.trigger === trigger)
  if (!match) throw new EncryptionStateTransitionError(from, trigger)
  return match.to
}

/** True when `value` is one of the declared states. */
export function isEncryptionState(value: unknown): value is EncryptionState {
  return typeof value === "string" && (ENCRYPTION_STATES as readonly string[]).includes(value)
}

/** Anything that can run raw SQL: an RLS request tx, or a privileged handle. */
export interface EncryptionStateExecutor {
  execute(query: unknown): Promise<unknown>
}

/**
 * The persisted half of the state machine, for a PRIVILEGED caller (the
 * mailbox reset): move every personal mail account owned by `userId` along
 * `trigger`. A request transaction moving its own user's mailboxes uses
 * `armOwnMailboxes` instead: under RLS this UPDATE needs
 * `mail:accounts:write` and is filtered silently without it.
 *
 * A row whose current state has no legal edge for this trigger is SKIPPED, not
 * raised on (`ready -> ready` is deliberately not a legal pair). The UPDATE
 * re-states the old value in its WHERE clause, so a row another session moved
 * in between is left alone rather than clobbered.
 *
 * Returns the ids actually moved.
 */
export async function advanceOwnerEncryptionState(
  tx: EncryptionStateExecutor,
  schemaName: string,
  userId: string,
  trigger: EncryptionStateTrigger,
): Promise<string[]> {
  const schema = quoteIdent(validateIdentifier(schemaName))
  const current = extractRows<{ id: string; encryption_state: string }>(
    await tx.execute(drizzleSql`
      SELECT id::text AS id, encryption_state
        FROM ${drizzleSql.raw(schema)}.accounts
       WHERE owner_type = 'user' AND owner_id = ${userId}::uuid`),
  )
  const moved: string[] = []
  for (const row of current) {
    if (!isEncryptionState(row.encryption_state)) continue
    let target: EncryptionState
    try {
      target = nextEncryptionState(row.encryption_state, trigger)
    } catch {
      continue
    }
    const updated = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        UPDATE ${drizzleSql.raw(schema)}.accounts
           SET encryption_state = ${target}
         WHERE id = ${row.id}::uuid AND encryption_state = ${row.encryption_state}
        RETURNING id::text AS id`),
    )
    if (updated.length > 0) moved.push(row.id)
  }
  return moved
}

/** The edges a mailbox owner takes on their own, once they hold keys. */
export type OwnArmTrigger = Extract<EncryptionStateTrigger, "enrolled" | "rotated">

/**
 * The caller's OWN personal mailboxes out of suspension (`enrolled`:
 * `pending_enrollment` / `paused` -> `ready`; `rotated`: `blocked` -> `ready`),
 * inside the caller's own request transaction, so it commits or rolls back
 * with the keyring write it follows.
 *
 * Owning the mailbox is what allows it, not `mail:accounts:write` (which no
 * member role holds; under RLS the UPDATE then matched nothing, silently, and
 * a member could not protect their own mailbox with a password). The
 * schema's `mailbox_arm_own` SECURITY DEFINER function
 * (`mailbox-crypto/post-sync-assertions.ts`) takes the user and org from the
 * transaction's own RLS context, never from an argument, moves only that
 * user's personal rows along exactly these edges, and refuses a caller with
 * no active mailbox identity and a shared agent's turn. Nobody can move
 * another person's mailbox through it, admins included.
 *
 * Returns the ids moved.
 */
export async function armOwnMailboxes(
  tx: EncryptionStateExecutor,
  schemaName: string,
  trigger: OwnArmTrigger,
): Promise<string[]> {
  const schema = quoteIdent(validateIdentifier(schemaName))
  const rows = extractRows<{ id: string }>(
    await tx.execute(
      drizzleSql`SELECT id::text AS id FROM ${drizzleSql.raw(schema)}.mailbox_arm_own(${trigger}) AS id`,
    ),
  )
  return rows.map((r) => r.id)
}

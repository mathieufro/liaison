// SPDX-License-Identifier: FSL-1.1-ALv2
//
// System users: per-org `kernel.users` rows that stand in for no person, kept because a NOT NULL
// foreign key needs an author (the erasure's "Deleted user" sentinel, the calls document creator
// "Liaison"). They are `user_type = 'system'` (migration 0366): every list, count and picker of
// people filters `user_type = 'member'`, so none of them shows one, while a join on the id (a
// message author, a document creator) still reads its name. Nobody signs in as one, and it never
// becomes a member: reactivating it or giving it a role is refused.

export const SYSTEM_USER_TYPE = "system" as const

/** The refusal to reactivate a system user (see reactivateUser). */
export class SystemUserError extends Error {
  readonly code = "SYSTEM_USER"
  constructor() {
    super(
      "This account is a system placeholder that Liaison keeps as the author of retained records (for example a deleted person's messages, or a call's notes). It is not a person: it cannot sign in, be reactivated or hold a role.",
    )
    this.name = "SystemUserError"
  }
}

/** The same refusal, for agent tool preflights. */
export const SYSTEM_USER_REFUSAL = {
  code: "USER_IS_SYSTEM",
  message:
    "This account is a system placeholder Liaison keeps as the author of retained records, not a team member: it holds no role, scope or dimension grant and cannot be reactivated. Nothing was changed.",
} as const

// SPDX-License-Identifier: FSL-1.1-ALv2
import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { kernel, organizations } from "./organizations"
import { users } from "./users"

/** The two stores a wrapped mobile build can be delivered through. */
export const pushPlatformEnum = kernel.enum("push_platform", ["ios", "android"])

/**
 * Which app registered the token (0364): the wrapped Capacitor app, or the
 * native iOS/Android apps. An FCM token does not say which app holds it, and
 * the native Android app takes data-only messages, so the sender needs it.
 */
export const PUSH_APPS = ["capacitor", "native"] as const
export type PushApp = (typeof PUSH_APPS)[number]
/** A token the native apps hold (data-only FCM, `aps.category` on APNs). Not an app-registry name. */
export function isNativePushApp(holder: string | undefined): boolean {
  return holder === PUSH_APPS[1]
}

/** The APNs host a token belongs to (S11). FCM tokens carry `production`. */
export const PUSH_ENVIRONMENTS = ["sandbox", "production"] as const
export type PushEnvironment = (typeof PUSH_ENVIRONMENTS)[number]

/**
 * What a token is for (0365): `alert` is the ordinary notification token every
 * row held before; `voip` is an iOS PushKit token that only rings calls. Every
 * notification reader filters `kind = 'alert'`.
 */
export const PUSH_TOKEN_KINDS = ["alert", "voip"] as const
export type PushTokenKind = (typeof PUSH_TOKEN_KINDS)[number]

/**
 * One registered device token per (user, platform, token).
 *
 * A device token is the ADDRESS of one person's phone, so the row is owned by
 * the user, not by the org: RLS is ownership (0088), which is narrower than
 * every other kernel table's membership rule and deliberately so. The push
 * fanout worker reads across users, and it does that privileged, the way every
 * other background reader in the tree does.
 *
 * `lastSeenAt` is what the registration route touches on a repeat POST, so a
 * client that re-registers the same token on every launch (the Capacitor
 * default) writes one row forever instead of accumulating one per launch, and
 * a token nothing has refreshed in months is identifiable as stale.
 *
 * `environment` is the APNs host the token was issued for (S11): an Xcode build
 * holds a sandbox token, a TestFlight or App Store build a production one. The
 * sender picks the host per row and rewrites the row when the other host is
 * the one that accepts it (0107).
 *
 * `sessionFamilyId` is the sign-in the device registered under (0364): the
 * refresh family of the bearer's session. Ending that family (sign-out, reuse
 * revocation) deletes the row (push/end-user-push.ts). Null on a row
 * registered before 0364, or by a bearer with no session.
 */
export const pushTokens = kernel.table(
  "push_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: pushPlatformEnum("platform").notNull(),
    token: text("token").notNull(),
    environment: text("environment", { enum: PUSH_ENVIRONMENTS }).notNull().default("production"),
    /** The app knows several servers: its pushes name their organisation (0158). */
    multiServer: boolean("multi_server").notNull().default(false),
    kind: text("kind", { enum: PUSH_TOKEN_KINDS }).notNull().default("alert"),
    /**
     * A VoIP row's alert row on the same phone (D34, 0365). Deleting the alert
     * row (sign-out, `forgetPushDevice`, a claim by another user) cascades to
     * the VoIP row, so a phone that signed out never rings.
     */
    pairedTokenId: uuid("paired_token_id").references((): AnyPgColumn => pushTokens.id, {
      onDelete: "cascade",
    }),
    app: text("app", { enum: PUSH_APPS }).notNull().default("capacitor"),
    sessionFamilyId: uuid("session_family_id"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("push_tokens_user_platform_token_idx").on(t.userId, t.platform, t.token),
    // The registration upsert's target once it names a kind (0365); the index
    // above goes in a later contract migration.
    uniqueIndex("push_tokens_user_platform_kind_token_idx").on(
      t.userId,
      t.platform,
      t.kind,
      t.token,
    ),
    index("push_tokens_org_user_idx").on(t.orgId, t.userId),
    index("push_tokens_paired_token_idx")
      .on(t.pairedTokenId)
      .where(sql`${t.pairedTokenId} IS NOT NULL`),
    check("push_tokens_environment_check", sql`${t.environment} IN ('sandbox', 'production')`),
    check("push_tokens_kind_check", sql`${t.kind} IN ('alert', 'voip')`),
    check("push_tokens_app_check", sql`${t.app} IN ('capacitor', 'native')`),
  ],
)

export type PushToken = typeof pushTokens.$inferSelect
export type NewPushToken = typeof pushTokens.$inferInsert

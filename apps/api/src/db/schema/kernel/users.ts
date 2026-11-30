// SPDX-License-Identifier: FSL-1.1-ALv2
import { sql } from "drizzle-orm"
import {
  boolean,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { kernel } from "./organizations"

// "suspended" is reserved for future use (admin-initiated temporary suspension)
export const userStatusEnum = kernel.enum("user_status", ["active", "suspended", "deactivated"])

export const users = kernel.table(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").notNull(),
    email: text("email").notNull(),
    passwordHash: text("password_hash"),
    totpSecret: text("totp_secret"),
    totpEnabled: boolean("totp_enabled").notNull().default(false),
    recoveryCodes: jsonb("recovery_codes").$type<string[]>(),
    totpLastUsedAt: timestamp("totp_last_used_at", { withTimezone: true }),
    name: text("name").notNull(),
    avatarUrl: text("avatar_url"),
    // Unguessable capability token for the public avatar-serving route
    // (`/api/avatars/<avatar_key>`). Combined with `orgId` it locates the stored
    // object (`orgs/<orgId>/avatars/<avatar_key>.webp`). Rotates on every upload;
    // NULL means no picture (initials fallback). See migration 0030.
    avatarKey: text("avatar_key"),
    timezone: text("timezone"),
    locale: text("locale"),
    authVersion: integer("auth_version").notNull().default(1),
    permissionVersion: integer("permission_version").notNull().default(1),
    status: userStatusEnum("status").notNull().default("active"),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    invitedBy: uuid("invited_by"),
    // `member`, `external` (someone from a client's company, who signs in to the
    // portal) or `system` (a per-org placeholder author that is no person, 0366,
    // modules/users/system-user.ts). It never changes for a user (trigger
    // users_type_immutable), and a restrictive policy hides external rows under
    // liaison_rls (users_members_only).
    userType: text("user_type").notNull().default("member"),
    // The client company of an external user, set exactly when user_type is external.
    // FK users_company_fk -> kernel.companies ON DELETE RESTRICT (0293).
    companyId: uuid("company_id"),
    // When the status last became `deactivated` (trigger users_deactivated_at, 0332); NULL
    // while active. A restricted record's claim counts its 7 days from it.
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("users_org_email_idx").on(table.orgId, table.email),
    index("users_external_company_idx")
      .on(table.orgId, table.companyId)
      .where(sql`user_type = 'external'`),
  ],
)

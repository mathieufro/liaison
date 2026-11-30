// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for push registration (routes.ts). The request
// schemas live here and routes.ts validates with them, so the contract and
// the validation are one definition (lib/native-contract.ts).
import { z } from "zod"
import { PUSH_TOKEN_KINDS } from "~/db/schema/kernel"
import { registerNativeMessage, registerNativeRoute } from "~/lib/native-contract"

export const pushTokenSchema = z.object({
  platform: z.enum(["ios", "android"]),
  // APNs tokens are 64 hex characters, FCM tokens are long opaque strings, and
  // both change shape between platform versions, so the bound is a sanity
  // ceiling rather than a format claim.
  token: z.string().min(1).max(4096),
})

export const pushRegisterSchema = pushTokenSchema
  .extend({
    environment: z.enum(["sandbox", "production"]).optional(),
    // The app knows several servers: its pushes name their organisation. Sent
    // on every registration and again when a server is added or removed; a
    // client from before the field sends none and is single server.
    multiServer: z.boolean().optional(),
    // Which app holds the token: the wrapped Capacitor app (the default, and
    // what every client from before the field is) or the native apps, whose
    // Android build takes data-only FCM messages.
    app: z.enum(["native", "capacitor"]).optional(),
    // Absent is `alert`, what every client before calls registered.
    kind: z.enum(PUSH_TOKEN_KINDS).optional(),
    // A voip token's alert row on the same phone (its `id`, which the phone
    // holds as its device id), D34: forgetting that device forgets the VoIP
    // token with it. Required with `kind: "voip"` (422 without it, routes.ts);
    // an alert registration sends none.
    pairedTokenId: z.string().uuid().optional(),
  })
  .refine((body) => body.kind !== "voip" || body.platform === "ios", {
    message: "A voip token is an iOS PushKit token",
    path: ["kind"],
  })
  // `app` names the phone client holding the token (PUSH_APPS: the native app or the
  // Capacitor shell), not a Liaison app from the registry.
  .refine(({ kind, app: client }) => kind !== "voip" || client === "native", {
    // Only the native iOS app rings through PushKit; the Capacitor app never registers one.
    message: "A voip token is registered by the native app",
    path: ["app"],
  })
  .refine((body) => body.pairedTokenId === undefined || body.kind === "voip", {
    message: "Only a voip token pairs with an alert token",
    path: ["pairedTokenId"],
  })

registerNativeRoute({
  method: "POST",
  path: "/api/push/tokens",
  operationId: "registerPushToken",
  summary: "Register this device's APNs or FCM token. Every call rotates the receipt credential.",
  auth: "bearer",
  requestBody: pushRegisterSchema,
  status: 201,
  response: z.object({
    /** The token row's id, which is also the device id receipts name. */
    id: z.guid(),
    /** The receipt-only bearer for POST /api/notifications/receipts; null for a voip token (rings write no receipts). */
    receiptCredential: z.string().min(1).nullable(),
  }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/push/tokens",
  operationId: "deletePushToken",
  summary: "Stop pushes to this device token (the caller's own rows only).",
  auth: "bearer",
  requestBody: pushTokenSchema,
  status: 204,
  response: null,
})

registerNativeRoute({
  method: "POST",
  path: "/api/push/unregister",
  operationId: "unregisterPushDevice",
  summary:
    "After a local sign-out: stop pushes to this device, authenticated by its receipt credential " +
    "(`Authorization: Bearer lnr_...`), no session needed. The same 204 for an unknown credential.",
  auth: "receipt",
  status: 204,
  response: null,
})

// ---------------------------------------------------------------------------
// The push payloads the native apps receive (sender.ts builds them; its tests
// parse what it builds with these schemas). Ids only, never content: a
// redacted push (a scope-tagged message, S17) carries no `title` and no `body`
// at all, and the app shows its own generic copy.
// ---------------------------------------------------------------------------

const PUSH_KINDS = ["mention", "dm", "approval", "attention", "node_session"] as const

/**
 * The APNs category of a native iOS push, by kind: the app registers one
 * UNNotificationCategory per entry (its actions), and the notification service
 * extension reads it to pick the redaction copy.
 */
export const NATIVE_PUSH_CATEGORY = {
  mention: "liaison.mention",
  dm: "liaison.dm",
  approval: "liaison.approval",
  attention: "liaison.attention",
  node_session: "liaison.node_session",
} as const satisfies Record<(typeof PUSH_KINDS)[number], string>

/** The fields both transports carry for the app, beside the alert itself. */
const pushRouting = {
  /** What the push is about, so the app routes the tap. */
  type: z.enum(PUSH_KINDS),
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  /** `liaison://thread/<id>`, `liaison://session/<id>` or `liaison://attention/...`. */
  deepLink: z.string(),
  replyRootId: z.string().optional(),
  /** The id receipts name (POST /api/notifications/receipts). */
  notificationId: z.string().optional(),
  /** `attention/<app>/<entityType>/<entityId>` for an item with no thread. */
  route: z.string().optional(),
  messageId: z.string().optional(),
  /** `message/<id>` or `attention/<app>/<type>/<id>`: what the app settles the notification by. */
  settle: z.string().optional(),
  /** The sending organisation's name (the app prefixes it when it knows several servers). */
  serverLabel: z.string().optional(),
  /** The sending server's origin: a push for another server is routed there first. */
  server: z.string(),
}

export const nativePushFcmDataSchema = registerNativeMessage({
  name: "NativePushFcmData",
  transport: "fcm",
  description:
    "The `data` of the data-only FCM message a native Android token receives (no `notification` " +
    "block; `android.priority` is high, normal for a silent push; `android.collapse_key` is `tag`). " +
    "Every value is a string. `title` and `body` are absent on a redacted push; the app shows its " +
    "generic copy. The app posts the notification itself, tagged `tag` (a newer one replaces it) " +
    "and grouped by `group`.",
  schema: z.looseObject({
    ...pushRouting,
    /** The person or thread the push is from; absent when redacted. */
    title: z.string().optional(),
    /** At most 120 characters of the message; absent when redacted. */
    body: z.string().optional(),
    /** The app icon's count, as a decimal string. */
    badgeCount: z.string().regex(/^\d+$/),
    /** "1": post quietly (no sound, low importance). Absent: a normal alert. */
    silent: z.literal("1").optional(),
    /** The notification tag: a newer push with the same tag replaces the older. */
    tag: z.string().optional(),
    /** The stack the notification joins (APNs `thread-id`'s equivalent). */
    group: z.string(),
  }),
})

export const nativePushApnsSchema = registerNativeMessage({
  name: "NativePushApns",
  transport: "apns",
  description:
    "The APNs body a native iOS token receives. Always `mutable-content: 1`, so the notification " +
    "service extension sees every push (it posts the `received` receipt). `aps.alert.title`/`body` " +
    "are the generic copy on a redacted push. `aps.category` is NATIVE_PUSH_CATEGORY by kind and " +
    "`aps.thread-id` the stack the push joins.",
  schema: z.looseObject({
    aps: z.looseObject({
      alert: z.looseObject({
        title: z.string(),
        body: z.string(),
        /** The organisation, on a phone that knows several servers. */
        subtitle: z.string().optional(),
      }),
      badge: z.number().int().nonnegative(),
      sound: z.literal("default").optional(),
      /** A silent push: no sound, passive. */
      "interruption-level": z.literal("passive").optional(),
      "thread-id": z.string(),
      category: z.enum(Object.values(NATIVE_PUSH_CATEGORY) as [string, ...string[]]),
      "mutable-content": z.literal(1),
    }),
    ...pushRouting,
  }),
})

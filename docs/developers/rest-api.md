---
title: Use the HTTP API
description: "See what a Liaison API key can call (creating tickets from your site or app), how to create one, and how the rest of the HTTP API authenticates."
---

Liaison's HTTP API has two kinds of credential, and they open different doors:

| Credential | Works on | How you get it |
| --- | --- | --- |
| **API key** | The public ticket ingest endpoints under `/webhooks/<orgId>/…` only | **Generate API key** in Tickets settings, `liaison config apply`, or the CLI |
| **Session access token** | Every `/api/…` route | Signing in. It lives 15 minutes and is renewed by the app. It stops working as soon as its session ends (sign-out, password change), even before it expires |

An API key never authenticates an `/api/…` route. To give an outside AI client access to your workspace, use the MCP server instead: see [Use Liaison over MCP](mcp.md). An MCP token does not work on `/api/…` either.

There is no OpenAPI or Swagger document for Liaison's API.

## Create tickets from your website or app

An API key belongs to the Tickets app. It lets your contact form, your app or your backend create tickets, with or without attachments.

### Create a key

1. Open **Settings › Apps › Tickets**, section **Inboxes**. You need `tickets:inboxes:admin`.
2. Click **Create API inbox**, or use an existing API inbox.
3. On the inbox, click **Generate API key**. The key is shown once. Click **Copy API key** and store it.

The inbox also shows its own ingest address, `<your Liaison address>/webhooks/<orgId>/inboxes/<inboxId>/tickets/create`, with **Copy**.

The **API keys** section of the same settings lists every key that still works, with **Label**, **Key** (its first characters), **Allowed origins** and **Last used**, and **Revoke**. Managing keys needs `tickets:settings:admin`.

You can also create keys without the browser:

- In a config file, the `apiKeys` section: each entry has a `label`, an optional `key` (supply one, or leave it out and Liaison generates one and prints it once, as `LIAISON_API_KEY` in the report) and optional `allowedOrigins`. See [`apiKeys` in the config reference](../reference/config.md#apikeys).
- `liaison tickets inbox create --name <name> --kind api --mint-key` creates an API inbox and mints its key. See the [CLI reference](../reference/cli.md#tickets-inbox-create).
- An agent with `tickets:settings:admin` can call `tickets__apiKeys.create` (gated: it waits for approval), `tickets__apiKeys.list` and `tickets__apiKeys.revoke`.

### Send a ticket

Pass the key in the `Authorization` header, as `Bearer <key>` or `ApiKey <key>`:

```
curl -X POST https://liaison.resonantaudiolabs.example/webhooks/<orgId>/inboxes/<inboxId>/tickets/create \
  -H "Authorization: Bearer <api-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "subject": "Amp hums on channel 2",
    "fromEmail": "sam@customer.example",
    "fromName": "Sam Lee",
    "textBody": "Since the last update, channel 2 hums at low volume."
  }'
```

The answer is `{"data": {"ticketId": "…", "ticketHandle": "…"}}`. The generic address `/webhooks/<orgId>/tickets/create` takes the inbox from `sourceInboxId` in the body, or uses the org's default.

| Field | Who may send it |
| --- | --- |
| `subject`, `fromEmail`, `fromName`, `textBody` or `htmlBody` (one is required), `honeypot` | Anyone, even without a key |
| `externalRef`, `appendIfExisting`, `priority`, `categoryId`, `categoryPath`, `team`, `sensitivity`, `assignedTo`, `contactId`, `attachmentFileIds`, `sourceInboxId` | A key only |

### Attach files

Upload each file first, as the multipart field `file`, to `/webhooks/<orgId>/tickets/attachments` (or `/webhooks/<orgId>/inboxes/<inboxId>/tickets/attachments`). This needs a key. The answer carries a `fileId`. Pass the ids in `attachmentFileIds` when you create the ticket.

That route takes files up to 10 MiB. A larger file, up to 100 MiB, goes in three calls and its bytes never pass through Liaison:

1. `POST /webhooks/<orgId>/tickets/attachments/uploads` with `{"filename", "mimeType", "sizeBytes"}`. The answer carries a `fileId`, an `uploadUrl` and the `headers` to send. A size over the limit is refused with `413 payload_too_large` and the limit in `maxBytes`.
2. `PUT` the file to `uploadUrl` with those headers, within 15 minutes. The body must be exactly `sizeBytes` bytes.
3. `POST /webhooks/<orgId>/tickets/attachments/uploads/<fileId>/confirm`. Liaison checks the stored size and answers the `fileId`, ready for `attachmentFileIds`. Only the key that asked for the upload can confirm it.

### Use a key in a web page

A key with **Allowed origins** is meant for a form in a public page, where every visitor can read it. Liaison then refuses:

- a request whose `Origin` is not in the list (`origin_disallowed`),
- any of `team`, `sensitivity`, `assignedTo`, `contactId`, `attachmentFileIds`, `appendIfExisting`, `sourceInboxId`, `externalRef` and `priority` (`browser_key_field_not_allowed`),
- a ticket for another inbox than the key's own (`inbox_scope_violation`).

Keep a key without allowed origins on your server only.

### Relay submissions you cannot vouch for

A key without allowed origins is trusted: Liaison links the ticket to an existing contact with the same `fromEmail`, may fill in that contact's empty name from `fromName`, and repeats your subject in the acknowledgement email. If your server only passes on what an anonymous visitor typed (a public form behind your own relay), send `"unverifiedSubmitter": true`. The ticket is then handled like one from a key with allowed origins:

- it links no contact and changes no contact,
- each client address may create at most 5 tickets a minute and 100 an hour (the address Liaison sees for the request, so pass the visitor's address through your proxy),
- the acknowledgement has a fixed subject and is capped per client address.

`team`, `attachmentFileIds`, `externalRef`, `priority` and the other key fields keep working. The flag only removes trust: only `true` is accepted (`false` answers `validation_failed`), it changes nothing for a key with allowed origins or without a key, and it cannot be sent with `contactId` or `appendIfExisting`, which both say who the sender is (`400`, `unverified_submitter_conflict`). A new ticket created this way answers `{"data": {"ticketId": "…", "ticketHandle": "…", "submitter": "unverified"}}`: if `submitter` is missing, the server ignored the flag. A repeated `externalRef` answers as before, without `submitter`.

### Errors

Errors come back as `{"error": {"code": "…", "message": "…"}}`. A missing, unknown or revoked key answers `401` with `invalid_api_key`. A body that does not validate answers `400` with `validation_failed` and the details. When Tickets is turned off for the org, the endpoints answer `503` (`app_disabled`). On a managed instance whose subscription is suspended or closed, they answer `403` (`org_suspended`, with `accessUntil` and `contact`), as the `/api` routes do.

## The `/api` routes

Every other route lives under `/api/` and expects `Authorization: Bearer <access token>`, the token of a signed-in user. These are the routes the web, desktop and phone apps use. They act with that user's scopes and are not a published, versioned contract.

Responses follow one envelope:

```json
{ "data": { "id": "…" } }
{ "data": [ … ], "meta": { "page": 1, "limit": 50, "total": 120 } }
{ "error": { "message": "Contact not found", "code": "…" } }
```

On a managed instance, two refusals come from the workspace's subscription rather than the request:

- `402` with `code: "payment_required"`: a call that spends AI or web usage while the renewal payment failed. Pay the open invoice in **Settings › Billing**.
- `403` with `code: "org_suspended"`, plus `accessUntil` (until when admins can still export and pay, or `null`) and `contact` (the billing address, or `null`): the subscription is suspended or closed. While suspended, an admin's own session keeps the billing and export routes; every other call is refused.
- `503` with `code: "org_moving"`, `retryAfterSeconds` and a `Retry-After` header (2 seconds): the organization is being moved to another server. For a few seconds writes are refused while reads still answer; just before, only the calls that start an agent turn (a chat or thread message) are refused. Retry after the delay: the same call then goes to the server the organization now lives on. The websocket closes with code `4005` and reconnects the same way.

A device sign-in (a command-line tool or another program holding a token capped to the scopes it declared) can run tools through these routes, and its calls count as a program's, never as a person's click. A gated tool waits for a person's approval and answers `{ "data": { "blocked": { … } } }`, and outside-text and host rules apply as they do for an [MCP client](mcp.md). A message it posts to an agent does not count as a person typing either.

The `liaison` command line signs in this way under the client id `liaison-cli`, which every server with device sign-in on accepts. Its token holds at most `kernel:apps:build` and `kernel:apps:logs` unless it asks for more, and then only read scopes and `kernel:apps:admin`, `kernel:roles:admin`, `kernel:agents:admin`, `kernel:skills:write` and `kernel:routines:write`; any other scope is refused at sign-in. A device sign-in never installs an app: `POST /api/apps/builder/drafts/:id/publish` answers `202` with `{ "status": "pending_approval", "approvalId", "summary" }` (the approval card a person decides), and the routes that install or change installed apps (`/api/apps/install`, `/api/apps/custom/install`, `/api/apps/catalog/:name/install`, `/api/apps/:name/upgrade/apply`, `/api/apps/:name/rollback`, `POST /api/apps/:name/outbound`, `DELETE /api/apps/:name`) answer `403`. Approving an app's interface (`POST /api/apps/:name/ui-approval`) from a device sign-in needs `confirm` set to the app's name.

The app builder's drafts also take `POST /api/apps/builder/drafts` (`base_name`, `title`, `template` or `files`), `PUT /api/apps/builder/drafts/:id/files` (`files`, `mode`, `message`) and `GET /api/apps/builder/drafts/:id/status` (the version installed and the past publishes), all with `kernel:apps:build`.

The built-in apps' tools also have a route each, `POST /api/app-tools/<app>/<tool>` (for example `/api/app-tools/tickets/reply`), with the body `{ "params": { … } }`: the same scopes, approvals and answers as the web's `POST /api/apps/run-tool`. Their settings are at `GET|PATCH /api/app-settings/<app>/org` and `…/user`. A tool or settings route of an app turned off answers `410` (`app_disabled`); one the person is kept out of, `403` (`app_restricted`).

The app catalogue reads that sit under `/api/apps` have the same answers at `/api/app-catalog`: `GET /api/app-catalog` (the app registry, admins), `…/connections` and `…/<app>/connections` (each app's connection forms), `…/features` and `…/<app>/features`, `…/dimensions` and `…/dimensions/<key>/values` (user admins). The MCP connections of Settings > Connected tools are at `/api/mcp-manager/connections…` as well as `/api/apps/mcp-manager/connections…`, with the same scopes; the OAuth callback pages stay at their `/api/apps/mcp-manager/oauth/…` address.

A write you may send again after a lost answer takes an `Idempotency-Key` header, a uuid you keep until you get an answer: tool routes that write, `POST /api/projects`, `POST /api/projects/:projectId/tasks`, `POST /api/contacts/resolve` and `POST /api/contacts/companies`; the knowledge creates (`POST /api/knowledge/documents`, `/collections`, `/source-links`, `/synced-sources`, `/synced-sources/:id/run-now`); `POST /api/agents`, `/api/agent/skills`, `/api/agent/routines`, `/api/agent/routines/:id/run-now`, `/api/agent/memories`; `POST /api/dashboards/:id/duplicate`, `/api/dashboards/tables`, `/api/dashboards/tables/:id/rows`; `POST /api/admin/invites`, `/api/admin/roles`; `POST /api/imports`, `/api/imports/previews/:id/start`, `/api/imports/uploads`, `/api/org/export`; `POST /api/settings/ai/keys`, `/api/settings/ai/servers`; an MCP connection's create; and `POST /api/connections/:app/:connection/credentials`. The same key and body again run nothing and answer the first status with a short replay (the new item's `id`, or `{ "blocked": { "approvalRequestId" } }`) and the header `Idempotent-Replay: true`: read the item again by its id. While the first is still running the answer is `409` `idempotency_in_flight`; after your permissions changed, `409` `idempotency_permissions_changed`; with another body, `422` `idempotency_conflict`. A read-only tool refuses the header (`400` `idempotency_not_supported`). A key lasts 7 days.

For automation, prefer the tools made for it:

- [`liaison` CLI](../provisioning-cli.md) for provisioning: org, users, roles, mailboxes, API keys, connectors (`liaison config apply`).
- [The MCP server](mcp.md) for an AI client that works in your workspace.
- [The API connector](../sales/connect-your-crm.md) for Liaison to read your own systems, rather than the reverse.

## Related pages

- [Tickets](../apps/tickets.md)
- [CLI reference](../reference/cli.md)

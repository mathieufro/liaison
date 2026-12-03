---
title: Invite and manage users
description: Invite teammates, give them roles, deactivate and reactivate accounts, and link imported history authors to real people.
---

You manage the people in your organization from **Settings › Users**, in the **Workspace** group. You need the `kernel:users:admin` scope, which the **admin** role holds.

## Invite a user

1. Open **Settings › Users** and click **Invite user**.
2. Enter the **Email address**.
3. Pick a **Role**. You cannot assign a role that grants more permissions than you have.
4. Click **Send invitation**.

Liaison emails the person an **Accept invitation** link. The invitation expires in 7 days. Once they have entered their name, their first open lands in the conversation with their own agent, where they can ask what the workspace is for and where to start. If the email already belongs to a user, the dialog offers to open that user instead.

On a local trial with no SMTP server, the email is written to the app log instead of being sent (see [Install Liaison](../getting-started/install.md#sign-in-the-first-time)). To invite many people from a file, list them under `users` in a config file and run `liaison config apply`: its report gives each invite link as `users[].inviteUrl`. See [Provision from a config file](../provisioning-cli.md).


## Which language Liaison's emails use

Sign-in codes, invitations, password resets, security codes, connect links and the client portal's emails are written in the recipient's language: the language they picked themselves (**Language**, under **You**), else their account's language, else the organization's default language. An invitation goes to someone who has no account yet, so it follows the organization's language, then the language of the person who invited them. English is used only when none of these is a language Liaison ships (English and French today). A hosted workspace starts with the language it was created in, as its default and its owner's.

## Change what a user can do

1. In the users list, click the person.
2. Under **Identity**, edit their **Name** if needed and click **Save**. A name cannot be blank. Someone who manages users without full admin rights cannot rename an account that holds more access than they do (the same rule as for deactivating it).
3. Under **What can this user do?**, click a role to grant it or revoke it. A user can hold several roles.
4. Under **Which teams and sensitivity levels**, set what data the user can see on top of their roles' grants. See [Control data visibility with dimensions](dimensions.md).

The permission count on the user page is the person's full access as their sign-in holds it: their roles and direct grants, the scopes every member holds, and the shared MCP servers they may use, minus the apps restricted against them.

The roles themselves are defined in **Settings › Roles & access**. See [Set up roles](roles.md).

## Set which apps a user's sidebar shows

1. In the users list, click the person.
2. Under **Sidebar**, switch off the apps they do not need. Each switch saves at once.

This only tidies their sidebar: they keep every access, the hidden apps still open from search and links, and they can show any app again in **Settings › Sidebar**. Their open apps follow the change at once. The agent tools `sidebar_apps_get` and `sidebar_apps_set` do the same for an admin who holds `kernel:users:admin`.

## Deactivate a user

1. In the users list, click **Deactivate** in the person's row.
2. Confirm in the **Deactivate user** dialog.
3. If the person is the account manager of companies, owns open deals or has open tasks, the dialog asks who takes them over. Pick a person, or **Leave them without an account manager**, then confirm again. Their open deals and open tasks go to the same person (or have no owner or assignee); won and lost deals and finished tasks keep them.

Someone whose away days named the person as next in line loses that next in line: their requests follow the usual routing again. The deactivation's message names them, and each of them gets a Home line saying who left and that they can name someone else on their profile.

A company the new manager cannot see stays without one: share it with them, then give it to them. Companies left without a manager show on **Home** for people who hold both `kernel:users:admin` and `kernel:companies:write`, as one row per person who left ("6 companies have no account manager since Léa Fontaine left"). The row goes once every one of them has a manager, or when the person is reactivated. **Ask agent to reassign** on the row asks your Personal agent to give those companies to someone; it proposes the change for you to approve.

A deactivated user cannot sign in, and their open sessions end at once: the access tokens they hold are refused within seconds and their open real-time connections close. Their phones and browsers stop receiving push notifications. Their routines pause with the reason (**Paused: missing access**) and do not run while the account is deactivated; when you reactivate them, each routine runs again at its next scheduled run or event (see [Routines](../agents/routines.md#fix-a-paused-routine)). Nothing they own is deleted, except the days they had said they would be away (or that their own calendar showed), and you can reactivate them later.

Away dates (said with `set_away`, by the person or by a lead for them) are recorded once: the same days and next in line said again record nothing new and send no second Home line. Ending them (`set_away` with `end`, **End early** on the profile, or the last day passing) hands back every ticket and task the next in line took on from the person or for one of their clients, unless it was passed on or closed. When the last day passes, the hourly check hands it back however many other away dates are running on the server. The answer names what came back, and the next in line gets a Home line. While picking a next in line on the profile, the person sees what that colleague cannot approve and how many companies name them account manager (`GET /api/user/preferences/away/cover-preview`).

You cannot deactivate:

- the last active administrator of the organization;
- someone who holds more permissions than you do.

To deactivate several people at once, tick their checkboxes and use the bulk action **Deactivate users**.

When an agent tries to deactivate a user (tool `kernel:deactivateUser`, or `bulkDeactivateUsers`), the action waits for a person to approve it. For someone who manages companies, owns open deals or has open tasks the tool needs `accountsTo` (a person's id, or `null`); without it nothing changes and the agent is told how many companies, open deals and open tasks they have. See [Approve what agents do](../agents/approvals.md).

## Reactivate a user

1. In the users list, click **Reactivate** in the person's row.
2. Confirm in the **Reactivate user** dialog.

The user can sign in again.

## When the organization has a seat limit

Whoever runs the server can limit how many people are active in the organization (**Settings › Organization › Usage and limits** shows it). Agents and deactivated people take no seat. Once every seat is taken, sending an invitation, accepting one, a first sign-in with the organization's single sign-on and reactivating someone are refused with **SEAT_LIMIT_REACHED**, which gives the limit and how many seats are used. Deactivate someone to free a seat, or ask whoever runs the server to raise the limit (see [Limit an organization](../provisioning-cli.md#limit-an-organization)).

## Clients with a portal account

A client can have a portal account: a separate kind of sign-in for people outside the organization. A portal account is not a member. It takes no seat, and it cannot reach any of the organization's data on its own; the database refuses it.

A portal account signs in only through the client portal, with a one-use link mailed to its address that works for 15 minutes. The member sign-in (password, emailed code, single sign-on, password reset) never signs it in and sends it nothing. An invitation to an address that belongs to a portal account is refused with **EMAIL_IS_PORTAL_USER**: the same person cannot be both a member and a client.

A portal account never appears where you pick a colleague, for an administrator too: the people list, share dialogs, mentions, assignee menus, the agent's colleague search (`users_search`), approver lists and notification targets list members only. A client holds no role, no scope and no dimension value: `assign_role`, `grant_user_scope` and `grant_dimension_value` refuse one with **USER_IS_EXTERNAL** and change nothing, and the database refuses such a grant too.

These scopes cover clients:

| Scope | What it allows |
|---|---|
| `kernel:portal:admin` | See and manage clients' portal accounts |
| `kernel:portal:share` | Choose what a client company sees in its portal |
| `kernel:portal:logs` | Read what clients did in the portal |
| `kernel:client_actions:read` | See the requests sent to clients to sign, accept or approve |
| `kernel:client_actions:write` | Send and withdraw requests to clients to sign, accept or approve |

`kernel:portal:admin` is an administration scope, like `kernel:users:admin`: it can be given to a person, but never to a role agent's scope ceiling. None of these scopes is in the **member** role or in Full Member: give them by name. Without `kernel:portal:logs`, the audit log shows no portal row.

## When the managed subscription is suspended

On a managed instance whose subscription is suspended (unpaid, or ended), only admins can sign in, and only to **Settings › Billing** and the organization's export. Other people get **org_suspended**, with the date until which admins can still export and the address to contact about billing. In the app, every screen then shows **Workspace suspended** with that contact; admins who still have access get **Export your data** and **Billing** there, and others **Sign out**. Once the subscription is closed, nobody can sign in. See [When a payment fails or the subscription ends](settings.md#when-a-payment-fails-or-the-subscription-ends).

## Delete an account

There is no admin action that deletes a user. Each person can delete their own account in **Settings › Security › Delete my account**, after confirming a 6-digit code sent by email, or, for an account that signs in with a password and no two-step verification, by typing that password instead (the dialog offers **Use my password instead**; an account without a password never sees a password field). A password typed there is held to the sign-in's limits on the same counters: wrong ones count against the next sign-in, a sign-in lockout blocks it too, and each wrong one is recorded in the audit log. Their profile, personal agent and its memory, preferences, connected accounts and registered devices are deleted. What they shared with the team (messages, tickets, documents) stays, without their name: it is signed **Deleted user** (in French, "Utilisateur supprimé"). The only admin of an organization cannot delete their account while other people are active members: they first make another member an admin, or remove the other members and delete the workspace.

When the admin is the organization's only active member, they delete the workspace with their account instead, confirmed by the same emailed code or password (`POST /api/auth/account/delete-workspace`). On Liaison Cloud the workspace closes at once, its subscription ends without a refund, and it is deleted on the date the answer gives. On a self-hosted server the organization and everything in it are deleted right away; the server's operator organization (`LIAISON_OPERATOR_ORG_ID`, else the first one created) can be deleted this way only when it is the last one on the server. The apps learn which of the two applies from the server itself: refusing a sole member's plain account deletion (`409 SOLE_MEMBER`), the server adds `workspaceDeletion`, either `{ "timing": "deferred", "afterDays": 30 }` (closed now, deleted that many days later) or `{ "timing": "immediate" }`, so the timing shown before the last tap is always this server's. A code refused too many times answers `422` with the code `STEP_UP_CODE_VOIDED` (ask for a new one), and past the day's limit of wrong codes the answer is `429` with `STEP_UP_CODES_EXHAUSTED` (try again tomorrow).

**Deleted user**, and **Liaison** (the author of call notes), are system accounts, not people. They never appear in the members list, in pickers or in seat counts, and they cannot be reactivated or given a role.

## Link an imported author to a person

Imports (for example a Slack import) create accounts for the authors of imported history, so messages keep their original author. These accounts cannot sign in and cannot be reactivated.

1. In **Settings › Users**, open the **Imported** tab.
2. Click **Link to a person** in the row.
3. Pick the **Person** and click **Link and merge**.

Everything the imported author holds moves to that person: messages, mentions, reactions, files, conversations and the dates they are away. The imported account is then removed. This cannot be undone.

To give one of these people their own access, invite them with their real email.

## Set how people sign in

The first administrator to sign in to a new workspace is greeted by their agent in a pinned **Set up your space** conversation. On Liaison Cloud the workspace's first sign-in link opens straight on that conversation; later sign-ins open where the person left off. See [Set up a new workspace with your agent](../agents/how-agents-work.md#set-up-a-new-workspace-with-your-agent).

Sign-in is passwordless by default: a person enters their email, clicks **Continue with email** and types the 6-digit code (valid 10 minutes) or opens the link in the email. A person who has a password can choose **Sign in with a password** instead, and changes it in **Settings › Security › Change password**. Changing or resetting a password ends every session of that person and every AI tool they connected over MCP; the tools must connect again. It also stops push notifications to every phone and browser the person registered: the phone app registers again at its next launch, and in a browser the person turns notifications on again.

A sign-in link that someone else sent you, such as the one that opens a new hosted workspace for its owner, does not sign you in by itself: the page first shows **Sign in to** the workspace's name and the account it signs in as, and signs in only when you click **Continue**. Such a link works once, for 10 minutes, and only at the workspace's own address. When the signup page added the goal you picked (`&goal=knowledge`, `support` or `projects`), **Continue** passes it on and your agent's setup starts there (see [Set up a new workspace with your agent](../agents/how-agents-work.md#set-up-a-new-workspace-with-your-agent)). Any other value is ignored, and so is a goal on an emailed link.

A sign-in stays open for 30 days from its last use. A browser that loses the answer to a session renewal on a bad network (a train, a tunnel) and retries within 3 minutes stays signed in. If an old renewal token is used again after its replacement was already in use, Liaison treats it as stolen and ends that one sign-in (the device or browser that presented it), which then asks the person to sign in again. The person's other sign-ins, on other devices and browsers, stay open.

Admins with `kernel:org:admin` see a **Sign-in methods** section in **Settings › Security**:

| Setting | What it does |
|---|---|
| **Email sign-in link** | Always on. People get a one-time link by email whenever the server can send email. |
| **Single sign-on** | Add OIDC providers with **Add SSO Provider**. |
| **Google credentials** | The Google OAuth client used for Google sign-in. |
| **Require two-step verification for administrators** | Anyone who can administer the organization must enter an authenticator app code at sign-in. |

A single sign-on or Google client lists one redirect URI: `<BASE_URL>/api/auth/oauth/callback`, or `<LIAISON_OAUTH_REDIRECT_BASE>/api/auth/oauth/callback` on a server that sends every provider to one central host (see [Connecting apps](../connecting-apps.md#one-redirect-host-for-several-org-hosts)).

Each person turns on their own two-step verification in **Settings › Security** with **Enable 2FA**.

At sign-in, after the emailed code or the password, a person with two-step verification enters the code from their authenticator app or one of their recovery codes. After 5 wrong codes in a row the sign-in is refused for a while (`429` with the code `TOTP_LOCKED` and a `Retry-After`) and has to start again from the email code or the password once the wait is over; the apps say how long, in minutes. A sign-in left too long at this step is refused with `TOTP_CHALLENGE_EXPIRED` (start again). Past the day's limit of 10 wrong authenticator codes the answer is `429` with `TOTP_CODES_EXHAUSTED`: a recovery code still signs in, and the apps switch the step to one.

A few actions ask a signed-in person to confirm it's them again, with their password or a 6-digit code sent by email for that one action: turning two-step verification on or off, resetting or changing the key of an encrypted mailbox, making a private mailbox transparent, connecting an AI tool with full access to their account (an MCP client not limited to one of their agents, see [Use Liaison over MCP](../developers/mcp.md); code only, emailed as soon as the approval page opens), and deleting their account (the code, or the account's password when it signs in with a password and no two-step verification). A code sent for one of these confirms only that action, and expires in 10 minutes.

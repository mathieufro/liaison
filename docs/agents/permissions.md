---
title: Control what agents can access
description: "Understand how an agent's access is bounded by its owner and the room, and ask for or grant extra access."
---

An agent can only do what the people it works for are allowed to do. This page explains the limits, how to see why an agent is blocked, and how a member asks for more access and an administrator decides.

## How access is bounded

Access is expressed as scopes: capability strings in the form `app:resource:action`, such as `tickets:tickets:read`. Granting a shorter scope grants everything under it, and `*` grants everything. People receive scopes through roles and individual grants. See [Roles](../admin/roles.md) and [the scope reference](../reference/scopes.md).

Each agent also has a ceiling: the most it may ever do. On every turn the agent works with the intersection of its ceiling and the people involved. It never gets the union.

| Where the agent is working | What bounds it |
| --- | --- |
| Direct message with you | Its ceiling intersected with your permissions. |
| Channel or group conversation | Its ceiling intersected with the permissions of every person in the room. |
| Routine run | The scopes chosen on the routine, and the owner's permissions. If the owner no longer holds one, the routine pauses. |
| Delegation to another agent | The requester's permissions intersected with the other agent's ceiling, then the room's limit. |
| Sub-agent | What the agent that started it had, intersected with the sub-agent role's ceiling and any narrower scopes requested. |

A few scopes are held only by their exact grant: `*` or a shorter scope does not hold them. They are `projects:margin:read`, `projects:cost_rates:write` and `projects:timesheet:read`, and a document's own edit scope with no `app:` part (such as `clevel`). Everywhere scopes are combined, one of them survives only where every side names it exactly: an admin holding `*` who asks an agent whose ceiling lists `projects:margin:read` gets no margin through it, a conversation with such an admin in it loses it too, and a ceiling of `*` or `projects:*` carries none. The same holds when you set one up: a routine, an agent's or sub-agent role's ceiling, or an agent-bound connection names one only if you hold it exactly. Saving an agent is judged on what it adds: a scope already in its ceiling stays, whoever saves, so an admin holding `*` can rename an agent whose ceiling lists `clevel`, or narrow it, but cannot add `clevel` to it. When you narrow a person's own agent, it loses only the scopes you removed. A post or approval carrying data such a scope classifies is shown only to people who hold it exactly. A document's edit scope is always one bare word such as `clevel`.

Because of this, adding a colleague with fewer permissions to a conversation can reduce what an agent can do there. When that happens the agent says **Some capabilities are unavailable here** and the message offers **Continue in a DM**, where only your own permissions count.

### The ceiling by agent kind

| Kind | Its ceiling |
| --- | --- |
| Personal agent | Your own permissions. It follows them when they change. |
| Role agent | Set by an administrator in **Settings** under **Capabilities**. It cannot be wider than what that administrator may grant. See [Create an agent](../agents/create-an-agent.md). |
| System agent (`@base`) | A common base: skills, conversations, memory, contacts, files, knowledge, projects, dashboards and reading approvals. A release that adds to the base adds it to `@base` and every role agent when the server starts. |

Administration scopes are meant for people: every scope that asks a person for a second factor when the organization requires one. That is `*`, any scope whose last part is `admin` (such as `kernel:org:admin`, `kernel:apps:admin`, `kernel:agents:admin` or an app's `tickets:settings:admin`), and a wildcard over a kernel one (`kernel:*`, `kernel:users:*`). Keep them out of a role agent's ceiling: `liaison config apply` refuses a role agent that lists one, and an approved access request never adds one.

A person's own mailbox is the exception to every ceiling: only that person and their personal agent read it. A role or system agent never does, whatever its ceiling, even on that person's turn. See [Mail](../apps/mail.md#what-agents-can-do).

### Data limits

Scopes say what a person can do. Data dimensions say which records they see, for example one territory or one team. Agents see exactly the records the person would see, because the limit is applied by the database and the response filter, not by the agent's judgment. See [Data dimensions](../admin/dimensions.md).

Some records can be closed to the organization by the people who own them, such as an agreement whose organization access is **none**. Only the people named on it read it; no role, scope or administrator grant opens it, and an agent acting for someone else sees nothing of it. See [Prepare agreements](../apps/agreements.md#decide-who-can-see-an-agreement).

What an agent reads from such a record stays with its list. A reply, post or note it writes afterwards can be read only by the people on the list. A post into a conversation with anyone else waits for the approval of the person who asked, and nobody else sees that request. The same holds for a Knowledge document with **Restricted** access.

### Apps people cannot use

An administrator can turn an app off for everyone, or restrict it to some people. People without access do not see the app in the sidebar, and their agents cannot use its tools. A scope request for an app that is off or restricted away is refused with a message instead of reaching an administrator's queue.

A scope every member holds counts when working out who can approve a request, in the same way: they keep it unless the app is restricted against them.

## Find out what an agent is missing

Ask the agent why it cannot do something. It has two tools for this:

- `list_locked_capabilities` lists the tools in your organization that it has no scope to use, with the exact scope each one needs.
- `tool_search` finds the tools it can load. Only tools inside its access are loaded.

When you try something in the app and are refused, the toast reads **Permission denied. You need the "scope" scope for this.** If the scope can be requested, the toast has a **Request access** button, which asks for every scope the refusal names. A refusal that is not about a scope (a record only its owner may change) shows the server's own reason instead of a bare "no permission", followed by its **Way forward:** sentence.

Every refusal for a missing scope, in the app or to an agent, names the scopes and says how to ask for them (`kernel__request_scope`), so the agent can tell you what you lack and offer to ask for it.

Every other refusal ends with a **Way forward:** sentence that says who can do it or what to do instead: ask the record's owner, ask in a direct message, or do it yourself in the app. When you hold the access but someone else in a group conversation does not, the agent's write waits on an approval card that only you see, instead of being refused.

## Ask for more access

### From the app

1. Click **Request access** on the **Permission denied** toast.
2. A success toast reads **Access request sent to your admin.** A repeat request for the same scopes is merged into the first one.

### Through your agent

1. Tell the agent what you want to do.
2. When it explains that it lacks a scope, confirm that you want it to ask.
3. The agent calls `request_scope` with the exact scope strings and a reason. It should file the request only after you confirmed.
   A role or system agent never files a request for mail access: it tells you it cannot open your mailbox and names your personal agent instead, and the request is refused without reaching an administrator.
   Asking for access does not mark the conversation. The request names only the scopes and a reason, so it does not make later actions wait (see [Hold actions after outside content](approvals.md#hold-actions-after-outside-content)).
   After the agent has read a record only some people may open, such as an agreement closed to the organization, a request for access or a new sub-agent role that carries free text waits like any other write: the administrators who would read it may not be allowed to read that record, so the person who asked decides first.
4. You get a notification when the request is decided. The agent also speaks first in the conversation, to say what it can now do or that it still cannot.

## Decide access requests

Administrators with `kernel:scope_requests:admin` review requests. Each pending request also waits in their **Approvals** list on **Home** (and the phone **Approvals** screen) as an **Access request**: who asks, for which app, what it allows and why. Click **Grant** or **Deny** on the row; **Details** lists every permission asked for. A decision has five seconds to **Undo**. On the phone apps, a request reads the same way, in words ("Tickets: manage categories", not the scope string), and an agent that asks is named for its owner ("Amina Cherif's agent"); tapping the request on Home opens the Approvals screen.

To review them with the deny reason field:

1. Open **Settings › Roles & access**.
2. In the **Access requests** section, read each request: who asked, which scopes, the reason, and the agent if an agent filed it (**via** the agent's name).
3. Click **Approve**, or click **Deny** and give an optional reason.

What approving does:

- It gives the person the permission. Their role stays as it is.
- If an agent asked and its ceiling lacks the scope, the ceiling is widened too. A personal agent's ceiling follows its owner's grants. Someone else's personal agent is never widened. A role agent never receives an organization-administration scope this way.
- You can only approve what you hold yourself. Otherwise the server refuses with a message that you cannot grant a scope you do not hold, and to ask a full administrator.
- The decision is recorded and announced in the conversation that asked.

An administrator can also use their own agent to read and change access: `describe_user_access`, `list_scopes`, `roles_list`, `get_role`, `users_list`, `list_dimensions` read it; `create_role`, `edit_role`, `delete_role`, `assign_role`, `remove_user_from_role`, `grant_user_scope` and `grant_dimension_value` change it. Every change waits in **Approvals** for a person. These need `kernel:users:admin` or `kernel:roles:admin`.

`describe_user_access` and the user page in **Settings › Users** show exactly the scopes the person's sign-in holds: their roles and direct grants, the scopes every member holds (marked `everyMember`), the shared MCP servers they may use (marked `mcpAccess`), minus the apps restricted against them (listed in `deniedApps`).

## Scopes that matter for agents

| Scope | What it allows |
| --- | --- |
| `kernel:agents:admin` | Create and edit role agents and sub-agent roles (`subagent_create`, `subagent_delete`, `subagent_get`), archive agents. |
| `kernel:agents:read` | Read an agent's composed definition: system prompt, skill bodies, tool list. Not part of the default member role. |
| `kernel:agents:spawn` | Start fresh-context sub-agents with `spawn_agent`, and list roles with `subagent_list`. |
| `kernel:agent:web` | Fetch and search the public web (`web_fetch`, `web_search`, `web_watch`, `watch_state`). |
| `kernel:agent:memory` | The gate for memory tools and notifications. |
| `kernel:bug_reports:file` | Report a bug about Liaison under your own name (`report_bug`). Every active member holds it whatever their roles, and an agent acting for them keeps it whatever its ceiling, as anyone may use **Report a bug**. |
| `kernel:dashboards:read` | List and open the dashboards you can see, your own and the org's (`dashboards_list`, `dashboards_get`). Every active member holds it whatever their roles, as everyone sees those dashboards under **Dashboards** in the bar on the left. Each block still reads its data as the viewer. A dashboard restricted to some people or roles stays invisible to everyone else, administrators included ([Share a dashboard](dashboards.md#share-a-dashboard)). |
| `kernel:data_subject:export:self` | Export everything the organization holds about yourself as a member (`data_subject_export`). Every active member holds it whatever their roles. Exporting anyone else needs `kernel:data_subject:export`. |
| `kernel:agent:memory:read` | Read the current user's agent memory. |
| `kernel:agent:memory:write` | Create, update or delete the current user's agent memory. |
| `kernel:threads:read` | Read conversations, search tools, list locked capabilities. |
| `kernel:threads:write` | Write conversations, ask and invite agents, run work on your computer. |
| `kernel:threads:admin` | Create org-wide pinned conversations. |
| `kernel:files:read` / `kernel:files:analyze` | Read files; analyze images and videos. |
| `kernel:skills:read` / `kernel:skills:write` / `kernel:skills:approve` | Read, write and approve skills. |
| `kernel:routines:read` / `write` / `run` / `delegate` | See [Schedule routines](../agents/routines.md). |
| `kernel:approvals:read` / `kernel:approvals:write` / `kernel:approvals:admin` | Read, decide and administer approvals. |
| `kernel:approve` | Decide kernel-level approvals. |
| `kernel:policies:read` / `kernel:policies:write` / `kernel:policies:admin` | Read, and configure, the approval policies. |
| `kernel:scope_requests:admin` | Review and decide access requests. |

## Next steps

- [Approve what agents do](../agents/approvals.md)
- [Tools agents can use](../agents/tools.md)
- [Roles](../admin/roles.md)

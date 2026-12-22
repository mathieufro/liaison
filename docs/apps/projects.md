---
title: Projects
description: "Plan work in Projects: create projects and tasks, move them across a board, track checklists and releases, and let agents keep tasks up to date."
screenshot: "assets/screens/projects.webp"
screenshotAlt: "The Projects overview listing four active projects with their task counts, and filters for status and due date in the sidebar."
---

Projects holds your team's work as projects and tasks on a board. You create tasks, move them between status columns, discuss them, and track checklists and releases. Agents can create and update tasks and summarise where every project stands.

## Create a project

1. Click **Projects** in the activity bar.
2. Click **New project**.
3. Enter a **Project name** and, optionally, a **Description (optional)**.
4. In **Columns (optional)**, type the board columns comma-separated, in board order, or leave it empty for the default columns. The last column counts as done.
5. Pick an **Icon** and a **Color**, then click **Create project**.

To change a project, open its actions and click **Edit project**. Its name, key, description, group, icon and colour are edited in place, in the project header; click **Save**. The key is the prefix of every task key (ERB in ERB-12), so it can change only while the project has no task: once it has one, even in the trash, the key is read-only. The project list in the sidebar shows each project's key before its name. A new project's key comes from its name (ERB for "Erbium board"). When that key is taken, Liaison picks a free one: it changes the last letter, then adds a letter or a number (ER2, ERBC, ERB10), so creating a project never fails for want of a key. A key you type yourself is refused if it is taken.

To sort a long project list, give projects a **Group (optional)** in **Edit project**, such as Product or Legal: up to 60 characters, and the groups already in use are suggested as you type. Projects with the same group sit under one heading in the sidebar. Projects without a group come first, with no heading, then the groups in alphabetical order. Click a group's heading to fold or unfold it; this device remembers which groups you folded, for you in this organization (someone else signing in on the same device starts with every group open). Empty the field to take a project out of its group. Archived projects stay in **Archived**, without groups.

To retire a project, open its actions and click **Archive project**. Its tasks are kept, and you can restore it from **Archived** in the sidebar with **Restore project**.

## Add tasks

A project or a task created from the phone apps is made once, even when a weak connection sends it twice.

1. Open a project and click **New task**, or type in **New task… (Enter to create)** at the bottom of the list.
2. In the dialog, enter a **Title** ("What needs doing?"), a **Description** (Markdown is supported) and a **Status**. The default is the first status.
3. Click **Create**.

Switch between **List view** and **Kanban view**. A list row shows who has the task and when it was last edited; when filters hide every row, the list names the filters that are on (they stay on from one project to the next) and offers **Clear filters**. The sidebar's numbers count every task in the open project. On the board, drag a card to another column to change its status.

## Work on a task

Open a task to set its **Assignee** (or **Assign to me**), **Due date**, **Priority**, **Release** (**Add release**) and whether it is **Blocked**. A task shows its status by name and its due date in one date style. A task can have subtasks.

- **Discussion**: write in **Add a comment… (Cmd+Enter to send)** and click **Comment**. **Promote to thread list** adds the task's discussion to your [chat](chat.md) sidebar.
  Type `@` to bring an agent into the discussion. Its answer shows there as it works, the same as in a chat: **Working** while it runs, each tool it uses, and any approval it asks for, inline.
  A notification about a comment names the task (**Task:** followed by its title and project) and opens the task on that comment. A task you cannot see shows **Task not found**.
- **Linked documents**: mention a Knowledge document or a Drive spec in the description with `#`, or attach a file. The person who attached a file, or a projects administrator (`projects:settings:admin`), can remove it from the task: click its remove button, then confirm. A file posted with a comment goes with that comment.
- **Checklist**: track the steps or acceptance criteria of the task.
- **Copy task key** copies the task's short key.
- Under the key, **Created by** names who created the task and when. When an agent created it, the line names the agent (or the routine) instead of the person it acted for.

A task assigned from a colleague who is away to the colleague next in line goes back to them when the away ends, unless it was reassigned again in between ([Settings, Profile](../admin/settings.md)).

**Copy link** (on a task, and in a project's actions menu) copies the page's address. Paste it in a message or a task description and it becomes a chip that opens the project or task; it never notifies anyone.

To delete a task, click **Delete task**. Deleted tasks go to the project's **Trash**, where **Put back** restores them. A pending request to change a deleted task (an agent's request to delete it, for example) is cancelled, and the card tells the person who asked why; **Put back** makes it pending again.

## Follow deals on a pipeline

A sales pipeline is a project whose board shows deals. Under its name, a line counts the open deals and their total, for example "9 open deals, €68,660. Quiet deals come first in each column." Click **New deal** to add one.

- Each column shows its stage, one sum per currency (two currencies are never added together) and its number of deals. **Won** and **Lost** show only the deals closed this month, as **Won this month** and **Lost this month**.
- A card shows the deal's key and title, its company, the amount, the owner's initials, **Next:** and the next step, and **Quiet for N days** since the last mail. The quietest deals come first in an open column; no colour marks them.
- Without deal access (`projects:deals:read`) the sums are hidden and a card reads **Needs deal access**. A reader who cannot read mail sees no quiet line.
- The routine template `deal-followups` drafts a follow-up for each quiet open deal from the deal owner's own mailbox; a deal whose owner's mailbox you cannot send from is skipped and named in the run's summary. `deals_followup_candidates` gives each deal every reason that holds it, in words, so a deal not quiet yet still says it would be held for an opt-out or a missing sender. See [Routines](../agents/routines.md).
- Drag a card to another stage: a line at the top of the board says where it went, with **Undo**. After a move to **Lost**, type the reason in **Why was it lost? (optional)**; it is saved when you leave the field. If the move fails, the card goes back and **Projects did not answer. No deal was moved.** shows.

A deal's contact is a person; a company's id given as `contactId` is read as the deal's company. Open a deal to see the **Deal** panel above its description: **Amount**, **Company**, **Contact** and **Next step**, with **Mark won**, **Mark lost** (with an optional reason) and **Reopen**. These buttons show only with `projects:deals:write`. If the deal cannot be read, the panel says **Could not read the deal. The task below is not affected.** and the task page works as usual.

To name a project's client, open **Edit project**, search in **Client (optional)** and pick the company; **Clear the client** removes it. Once a project has a client, its page shows a **Client** line under the header that opens the company's page. A company you cannot see reads **A company you cannot see**.

When an agent's change to a deal waits for a decision, its card names the deal, its key, its client and its pipeline to everyone who may open them, and says each change in words, for example **Mark the deal won: Supplier portal**. The amount already stored on the deal is not on the card, since reading it needs `projects:deals:read`; an amount the change sets is.

If you can read agreements (see [Agreements](agreements.md)), the project page also lists **Agreements**: each agreement that names the project, with its company and quote, and a deal's details say how many agreements name the deal ("1 agreement", "3 agreements"). You see only the agreements you may open, and drafts are not listed.

## Find tasks

1. In the Projects sidebar, type in **Search tasks…**. From a task, the search and every filter bring that task's project list forward (it opens if it was closed); the task stays open in its tab.
2. Filter with **Assigned to me** and **Due** (**Overdue**, **Due soon**, **Later**, **No due date**).
3. If your organisation has label groups, filter with **Labels** (see [Filter tasks by label](#filter-tasks-by-label)).
4. To get back to what you were working on, turn on **Recently involved** (see [Find the tasks you worked on](#find-the-tasks-you-worked-on)).

The default saved views are **My tasks**, **Due this week** and **Recently involved** on the Projects home, and **Active tasks** and **Recently involved** in a project.

## Find the tasks you worked on

**Recently involved** in the Projects sidebar lists the tasks you took part in over the last 14 days, the most recent first. On the Projects home it covers every project; in a project, only that project. A task is on the list when, in that window:

- you commented on its discussion, or someone mentioned you there;
- you changed its status, its assignee or another field, or moved it;
- you created it;
- someone assigned it to you, or it is assigned to you and changed.

Each row says why, for example "You moved it to Done · 2 hours ago" or "Riley mentioned you · 3 days ago". The other filters still apply on top. A saved view keeps the filter with its window, up to 90 days. A task you can no longer see, a deleted task or a task of an archived project never appears.

To change many tasks at once, select them and use **Change status…**, **Move…**, **Assign…** or **Set labels…**.

## Label tasks

Labels sort your tasks along axes your organisation chooses, such as Nature (bug, evolution, maintenance, support) or Domain. An admin defines each axis as a label group and its choices as values (see [Manage labels](#manage-labels)). A task holds at most one value per group.

1. Open a task. Each group shows as a chip in the task's header row, for example **Nature: bug**.
2. Click the chip and pick a value from the list. A group with no value on the task reads **Nature: not set**.
3. To remove the task's own value, click the chip and pick **None**.

A subtask shows its parent's value, in italics, until you give it its own. Hover the chip to see **Inherited from** the parent's task key. A value you set on the subtask replaces the inherited one for that group only. Clearing it brings the inherited value back.

On the Kanban view, each card shows its labels as small chips. When there are too many to fit, the last chip shows how many more there are (for example **+2**), and hovering it lists them.

An archived value stays on the tasks that already have it and reads **bug (archived)**. You cannot assign it to another task. If a group is archived, its chip offers no values to pick (**This group is archived**): you can only clear the task's own value with **None**, and an inherited value is read-only.

To label many tasks at once, select them and click **Set labels…**. The form has one list per group. Leave a group on **Unchanged** to keep each task's value, pick a value to set it, or pick **None** to clear it, then click **Set labels**. If no label group exists, the form says **No label groups**.

If your organisation has no label group, no label chip and no **Labels** filter appear.

## Filter tasks by label

1. In a project, click **Labels** in the filter bar (on a phone, open the project menu and click **Filter by label**).
2. Under each group, pick one value. Pick it again to unpick it. Picking values in several groups keeps only the tasks that match all of them.
3. Pick **No label** under a group to see the tasks with no value in that group.
4. The button then reads **Labels · 2** (the number of groups in use). Click the clear control (**Clear label filter**) to remove the filter.

The filter matches the value a task shows, including a value inherited from its parent. Archived values stay in the list, marked **(archived)**, so you can still find old work. The label filter is saved with a saved view, and it also works on the Projects home across all projects.

## Customise statuses and checklist levels

1. In a project, open **Manage statuses**.
2. Click **Add status**, rename or delete a column, and tick **Counts as done** for terminal columns. A column must be empty before you can delete it.
3. Under **Checklist validations**, add the levels a checklist item must pass, such as a review step. Without levels, each item is a simple checkbox. A project can have at most 8 levels.

## Add fields to a project's tasks

A project can declare up to 40 task fields: typed attributes every task of the project can carry, such as a "Problem type" choice, a serial number or an amount. A field has a key, a label and a type: text, number, amount (with its currency), date, choice, choices, checkbox, person or link. A field can be required. A dashboard table's `months`, `lookup` and `formula` columns have no task field counterpart: a project refuses them, and the task fields editor does not offer them.

To set them yourself, open the project and click **Fields** in its toolbar (on a phone, in the project menu). In **Task fields**, add a field with its label and type, tick **Required**, reorder fields with the arrows, edit a choice field's **Options** or remove a field, then click **Save fields**. Renaming an option renames it in every task that holds it. When the tasks' values stop a change, the dialog says which field and options are in the way.

Or ask an agent to set them (`fields_set`), or to create the project with them (`createProject` takes `fields`). Values are checked like the cells of a dashboard table: a value that does not fit its field, or a key the project does not declare, refuses the change and names the field. A required field must be filled when a person or an agent creates a task; imports, templates and moves never ask for it.

- Taking a field off the project keeps the tasks' values, hidden. Putting the same key back shows them again.
- A field's type cannot change while tasks hold values of it, and a choice option cannot be removed while tasks use it, unless you rename it to a kept option: the values are rewritten.
- A link value shows its label only to people who may open the linked app. Others see **Linked record**. The same holds for a template copied from a project (its maker's view) and for the task an event routine receives (its owner's view).
- Moving a task to another project keeps the values that fit the destination's fields and puts the others aside. They come back if the task returns.

On a task's page, the **Fields** section lists the project's fields under the status line. Click a value to edit it: it saves at once. **New task** asks for the required fields. A project without fields shows no **Fields** section.

## Status history

Every status change of a task is recorded: the status it left, the one it entered, who moved it (a person, their agent, a routine) and when. The history is append-only: nobody, an administrator included, can change or remove an entry; it goes only with its task. An imported task with an earlier creation date entered its status at that date. A task created straight into a status counts as entering it. On the task's page, the status pill is followed by how long the task has been in it (**for 6 d**). When an automation keeps a deadline on the task in this status (a wait step of a routine fired on it), the line adds it: **SLA in 20 hours** while it runs, **SLA passed yesterday** in red once the deadline passed with the status unchanged (as soon as its time comes, even before the automation runs again); with no such automation it says nothing about an SLA. **Where the time went** draws one segment per status the task has been in, in the status's colour, with the time spent below. **Automations on this task** lists the recent routine runs fired on it, a coloured dot for each run's state. Click **Status history** to list its changes, newest first. Agents read a task's history and how long it has been in its status with `get`, and every change emits the `projects:task:status_changed` event, which event routines can react to.

## Chart a project on a dashboard

`tasks_aggregate` counts a project's tasks (or up to 50 projects' at once) by status, handler (assignee), priority, due date, time in their status, SLA state or a choice, person, checkbox or date field, and can sum or average a number or amount field. Amounts in different currencies are never added together: each row then says its currency, one row per currency. Done tasks are left out unless you ask for them. It counts only the tasks you can read, so a dashboard shows each viewer their own figures. Any dashboard block can read it: a bar on `groupLabel` and `value`, a metric that sums `value`.

- **Time in status** groups tasks by how long they have been in their current status: less than 1 day, 1 to 3 days, 3 to 7, 7 to 14, 14 to 30, 30 days or more (or your own bounds).
- **SLA state** checks whether each task reached one of the statuses you name within a number of working days of its creation (the organisation's working hours, Monday to Friday 09:00 to 18:00 by default): met, missed, open and on time, open and late.
- Each group lists its tasks when there are at most 50 (`taskIds`, and `tasks` with each task's title, status, handler and due date), and the `tasks_byProject` filter that lists exactly them. A bar with `"drillRows": "tasks"` and a task `link` opens the tasks behind it, each opening the task in a tab named by its title; `drillColumns` names what the list shows (Title, Status, Handler, Due). A table on a project's tasks names who last changed each task: the person, "<Name>'s agent" or "Routine <title>".

### A project overview dashboard

Ask an agent for "a project overview of Website" and it creates one dashboard in one call: a metric of open tasks, the pipeline (one bar split by status, in the board's order and colours, its legend giving each count), who has what (one row per handler with their avatar and a bar split by status), time in status (split by status), a metric of missed SLAs, and a table of overdue tasks that opens each task. A click on a segment lists its tasks. Example spec, with your project and status ids:

```json
{
  "v": 1,
  "blocks": [
    { "id": "open", "type": "metric", "title": "Open tasks",
      "source": { "kind": "tool", "tool": "projects:tasks_aggregate", "params": { "projectId": "<project id>" } },
      "map": { "value": "value", "agg": "sum" } },
    { "id": "status", "type": "bar", "title": "Pipeline", "width": 2,
      "source": { "kind": "tool", "tool": "projects:tasks_aggregate", "params": { "projectId": "<project id>" } },
      "map": { "x": "groupLabel", "y": "value", "colorField": "color", "keepOrder": true, "stackedSingle": true,
        "drillRows": "tasks", "drillColumns": [{ "field": "title", "label": "Title" }, { "field": "status", "label": "Status" }, { "field": "assigneeName", "label": "Handler" }, { "field": "dueDate", "label": "Due" }], "link": { "entity": "task", "idField": "id", "app": "projects" } } },
    { "id": "handler", "type": "bar", "title": "Who has what",
      "source": { "kind": "tool", "tool": "projects:tasks_aggregate", "params": { "projectId": "<project id>", "groupBy": "assignee", "series": "status" } },
      "map": { "x": "groupLabel", "y": "value", "series": "seriesLabel", "colorField": "seriesColor", "personField": "userId", "keepOrder": true, "horizontal": true, "stacked": true,
        "drillRows": "tasks", "drillColumns": [{ "field": "title", "label": "Title" }, { "field": "status", "label": "Status" }, { "field": "assigneeName", "label": "Handler" }, { "field": "dueDate", "label": "Due" }], "link": { "entity": "task", "idField": "id", "app": "projects" } } },
    { "id": "aging", "type": "bar", "title": "Time in status",
      "source": { "kind": "tool", "tool": "projects:tasks_aggregate", "params": { "projectId": "<project id>", "groupBy": "age_in_status", "series": "status" } },
      "map": { "x": "groupLabel", "y": "value", "series": "seriesLabel", "colorField": "seriesColor", "keepOrder": true, "stacked": true,
        "drillRows": "tasks", "drillColumns": [{ "field": "title", "label": "Title" }, { "field": "status", "label": "Status" }, { "field": "assigneeName", "label": "Handler" }, { "field": "dueDate", "label": "Due" }], "link": { "entity": "task", "idField": "id", "app": "projects" } } },
    { "id": "sla", "type": "metric", "title": "SLA missed",
      "source": { "kind": "tool", "tool": "projects:tasks_aggregate",
        "params": { "projectId": "<project id>", "groupBy": "sla", "sla": { "toStatusIds": ["<status id>"], "withinWorkingDays": 2 } } },
      "map": { "value": "value", "agg": "sum", "where": [{ "field": "group", "op": "in", "value": ["missed", "open_late"] }] } },
    { "id": "overdue", "type": "table", "title": "Overdue",
      "source": { "kind": "tool", "tool": "projects:tasks_byProject", "params": { "projectId": "<project id>", "due": "overdue" } },
      "map": { "columns": [{ "field": "title", "label": "Task" }, { "field": "assigneeName", "label": "Handler" }, { "field": "dueDate", "label": "Due" }],
        "link": { "entity": "task", "idField": "id", "app": "projects" } } }
  ]
}
```

### Edit tasks from a dashboard table

A [dashboard table](../agents/dashboard-tables.md) can show a project's tasks as its rows: its read-through columns are task values (title, status, assignee, due, priority, or any task field), and its own columns are notes kept per task. Editing a task value changes the task, with its history, as you; it needs the right to edit tasks, and it is refused when someone changed the task since you loaded the table (load it again and retry). The table shows tasks only to people who may read them in Projects. Adding a row creates a task; delete or archive a task in Projects.

## Automate a project with routines

A routine can react to a project's status changes and act on its tasks without an agent: assign the task, set a field or the status, comment, message a person or notify them, wait some working days and check again. The Projects app ships four routine templates for one project: `assign-on-status` (assign a task that reaches a status and tell the assignee), `remind-if-still` (remind the assignee when a task stays in a status two working days), `sla-to-reach` (tell the routine's owner when a new task is not done after three working days) and `notify-on-status` (tell the owner when a task reaches a status). See [Schedule routines](../agents/routines.md) for flows and filters.

To set one up from the project, open **Automations** in the project's top bar (on a phone, in the project menu). The tab lists the project's automations with an on/off switch, the trigger in words (its statuses as coloured pills), the last run's state as a dot with how long ago it ran, and a small strip with one segment per step of that run; click a name to open the routine. **New automation** shows the four templates. Pick one and the flow editor opens filled in for this project, its statuses already chosen (if the project has no status of that name, the editor says which one is missing until you pick one). Its name starts as the template and the project ("When a status is reached, assign · Website"), and that name is what lists and the routine's page show. Adjust the steps, the name and the description, then **Create the automation**.

## Send a client report

Client reports are off in a workspace until an admin turns them on: **Settings › Apps › Projects**, under **Features**, switch on **Client reports** (needs `kernel:apps:admin`), or `features: { client_reports: true }` on the `projects` entry of a config file ([Switch an app's features](../admin/settings.md#switch-an-apps-features)). Off, a project shows no **Client reports** line and agents have no report tools.

A client report is a short status report on one project for its client, sent by mail and shown on the client portal. A person always approves it before it goes: no routine, schedule or approval policy sends one.

A report exists only for a project whose reports a person shared with the client on the company's client access panel. Each section belongs to one portal share (`project_reports`, `project_progress` or `project_hours`), and a section of a share that is not open is refused when the draft is saved, and again when it is sent if the share was closed meanwhile (`SHARE_CLOSED`).

The `client-reports` routine template drafts one report per shared project on Friday at 15:00. It reads the week's sources with `client_report_sources_get`: task titles and statuses, pull request titles and the messages of threads linked to the project. Task comments and internal notes are not part of them. Hours appear only as the totals the portal shows (billed hours, or the retainer's hours so far), and only when the hours share is open and the project uses time and budgets. A week where nothing moved gets no draft.

`client_report_send` parks a card for a person (it expires after three days, and nothing goes out). The card shows what goes out and to whom, and warns, without blocking, on any text that matches an internal note of the project or the name of an active member of your team. Just before it goes out, the send checks the client's mail since the card was made: a reply or a delivery failure from the recipient stops it and closes the card, an automatic reply holds it until the date it gives, and a check that cannot run makes it wait. A stopped report is not sent and stays a draft. Once sent, the report does not change: a correction goes in next week's report. Reading and writing reports needs `projects:reports:read` and `projects:reports:write` (the lead role holds both).

## Project templates

A template holds the status columns, the task fields and a task tree a new project starts with, each task with its priority, status and field values. Ask an agent to save one (`template_save`), from scratch or by copying a project's statuses, fields and open tasks, then to create a project from it (`instantiate_template`). A stored template that can no longer be read refuses to create a project rather than create one without its tasks; `templates_list` marks it `unreadable`.

## Manage labels

You need `projects:labels:admin` (the `admin` role has it).

1. Open **Settings › Apps › Projects**, section **Labels**.
2. Click **+ Add** to add a group, then use **Add inside** on it to add its values. Use **Rename** to rename either, drag to reorder values within a group, and **Archive** to retire one.
3. Click **Save**. The whole tree saves at once. If someone else saved first, the page says **Changed by someone else. Reload to see it.**; click **Reload**, then redo your change.

Names are 1 to 60 characters and unique within their group, ignoring case. A value cannot move to another group: create a new value there instead. Groups and values have only two levels.

Archiving a group archives its values with it. Archived labels leave the Settings tree, so you restore one through an agent: `labels.archive` with `archived: false`. Restoring a group brings back its values.

## Report CI release status into a project

A CI system such as TeamCity or GitLab can report build and release status into a project through a signed webhook.

1. Open **Settings › Apps › Projects**, section **CI release status**. You need `projects:settings:admin`.
2. Connect with a **CI system label (e.g. teamcity-prod)** and, optionally, the **Project name for release-status tasks (created if absent)**. Connecting creates the webhook signing secret.
3. An agent with the admin scope can read the secret with `webhook_info`.
4. Configure the CI system to POST a release-status JSON payload to the projects app's `ci-status` webhook, signed with HMAC-SHA256 (base64) in the `x-projects-ci-signature` header. Each payload needs a fresh `ts` (deliveries older than 10 minutes are rejected; change it with the `ciWebhookTtlSeconds` config key) and an `externalRef`, so repeat deliveries update the same task.

## Import projects and tasks

Tasks import as the `projects.task` kind (matched on `externalRef`; the project and status are found by name or created), projects as the `projects.project` kind (matched on name, with their statuses). Importing tasks needs `projects:tasks:write` and `projects:projects:write`. Each import is a run you can undo from **Settings › Organization › Imports** (see [Undo an import](../admin/settings.md#undo-an-import)).

A task record can carry its attachments (`attachments`: a file name, its type and the id of an uploaded file, with the date and the author's email when known): each is stored as a file of the task, dated and attributed like the original. A task record can carry its checklist (`checklist`: items with a title, details and whether they are checked) and its dependencies (`dependsOn`: the `externalRef` of the task it waits on, and `blocks` or `relates`). A dependency on a task the run brings later is linked once all the run's tasks are in; one whose task never arrives, or that you cannot see, is counted as unresolved and the task still imports.

A preview of a task import runs the same checks as the run, without writing anything: a task whose parent is neither imported nor earlier in the import, a comment with a date that cannot be read, or an attachment of a refused file type is counted as refused before anyone approves the run.

Project templates import as the `projects.template` kind: a name and its task tree (`structure`: tasks with a title, a description and child tasks, at most eight levels deep). A template whose name exists is skipped. Importing templates needs `projects:settings:admin`.

## Attach files to imported tasks

After you import tasks with `liaison projects import`, attach their original files from a local folder:

```
liaison projects attach-files --file <ndjson> --files-dir <dir> [--org <slug>] [--dry-run] [--placeholder-unknown-users]
```

Each file is matched to its task by `externalRef`, backdated, and kept under its original uploader. Nobody is notified. Every file path in the NDJSON is relative to `--files-dir` and may not leave it. A re-run skips files already attached. Add `--dry-run` to check the batch first. An unknown uploader email fails the batch unless you pass `--placeholder-unknown-users`, which creates a deactivated user for it. See the [CLI reference](../reference/cli.md#projects-attach-files).

## What time and budgets is for

Time and budgets is for two things: billing a project's clients and planning a project's capacity. It is not for evaluating anyone's work or performance, and nothing in it is built to do that.

- **Nothing is captured.** There is no timer, no keystroke or idle detection, no screenshot and no activity tracking. Time spent is only what a person says they spent.
- **No figure judges a person.** There is no productivity score, no utilisation figure and no ranking or comparison of people. Capacity lists planned time in name order, and a day off shows only as a smaller number.
- **A gap means nothing.** A missing entry, or a day with no commit or meeting, never lowers, flags or questions anything, and nothing reminds anyone to enter time.
- **Private events stay private.** On a reconcile card, a meeting or a mail cited as proof reads only "Meeting" or "Mail" and its date, written by Liaison, never its title: a health appointment or a staff representative meeting is never named. A colleague's personal calendar event is dropped.
- **Not the legal working-time record.** A project's dated sheet is billing support. It says so on the sheet, and it does not replace the record of working hours your country may require.

## Turn on time and budgets for a project

Time and budgets is off on every project until you turn it on, one project at a time. Ask the agent ("turn on time and budgets for Atlas"), or pass `timeBudgets` when you create or edit a project through the API (`POST /api/projects`, `PATCH /api/projects/:projectId`). You need `projects:projects:write`, which the `lead` and `admin` roles hold. A sales pipeline cannot use it.

- **What it adds.** A project that uses it can hold planned time (a timebox on a task, a period or the whole project), the time people say they spent (Took), a billing basis and its rate or fixed price, and dated hours.
- **The time tools follow the projects.** While no project uses it, the time tools are not in any agent's tool list or a coding agent's MCP list. The first project turned on adds them from the next message; the last one turned off removes them again. Nobody turns this on for the whole organisation.
- **Turning it off keeps everything.** Its rows stay, and nothing counts them until it is turned on again.
- **Only a person turns it.** A routine, a sub-run or a job is refused.
- **Tell your team first.** When the first project of the organisation is turned on, the person who turned it and every admin read a notice, once: tell the team what is recorded and why before anyone records time. With 50 or more people, consult your staff representatives first. Tell them too what an admin's organisation export holds: only the entries on a project's dated sheet, never a person's own private time or cost rate.
- **An archived project no longer counts.** While the only projects that use it are archived, the time tools leave the tool lists; restoring one brings them back.

## Telling your team

Before anyone records time, tell the people concerned what is recorded and why. In France, an employer must tell employees beforehand about any system that collects information about them (Labour Code, article L1222-4), and with 50 or more employees consult the staff representatives (CSE) first (article L2312-38). The notice the first project shows points here. Copy the template below, fill in the brackets, and adapt it with your own advisers: it is a starting point, not legal advice.

**English**

> **Time and budgets in Liaison**
>
> From [date], [company] uses Time and budgets in Liaison on these projects: [projects]. It is used to bill our clients and to plan our projects' capacity. It is not used to evaluate anyone's work or performance.
>
> **What is recorded.** Only the time you say you spent on a task, in your own words, entered by you or by your agent when you ask it. Nothing is recorded automatically: no timer, keystrokes, idle time, screenshots or activity tracking.
>
> **Who sees it.** Colleagues see only a task's total, never your part. On a project with dated hours, its lead and finance see each entry with its day, to bill the client, and can correct one; you then see who changed it.
>
> **What is never done.** No ranking or comparison of people, no reminder to enter time, and a missing entry never counts against anyone.
>
> **How long it is kept.** Each entry keeps your name for 36 months after the day worked; after that only its hours and cost remain.
>
> **Your rights.** You can read your own entries at any time and receive them in your data export. Questions: [contact]. [With 50 or more employees: the staff representatives were consulted on [date].]
>
> This is not the legal record of working time.

**Français**

> **Temps et budgets dans Liaison**
>
> À partir du [date], [entreprise] utilise Temps et budgets dans Liaison sur ces projets : [projets]. Il sert à facturer nos clients et à planifier la charge de nos projets. Il ne sert pas à évaluer le travail ou la performance de quiconque.
>
> **Ce qui est enregistré.** Uniquement le temps que vous dites avoir passé sur une tâche, avec vos propres mots, saisi par vous ou par votre agent quand vous le lui demandez. Rien n'est enregistré automatiquement : ni chronomètre, ni frappe au clavier, ni temps d'inactivité, ni capture d'écran, ni suivi d'activité.
>
> **Qui le voit.** Vos collègues ne voient que le total d'une tâche, jamais votre part. Sur un projet en heures datées, son responsable et la finance voient chaque saisie avec son jour, pour facturer le client, et peuvent en corriger une ; vous voyez alors qui l'a modifiée.
>
> **Ce qui n'est jamais fait.** Aucun classement ni comparaison des personnes, aucun rappel de saisie, et une saisie manquante ne compte jamais contre personne.
>
> **Durée de conservation.** Chaque saisie garde votre nom pendant 36 mois après le jour travaillé ; ensuite seuls ses heures et son coût restent.
>
> **Vos droits.** Vous pouvez consulter vos saisies à tout moment et les recevoir dans l'export de vos données. Questions : [contact]. [À partir de 50 salariés : le CSE a été consulté le [date].]
>
> Ce n'est pas le registre légal du temps de travail.

## Record time on a task

On a project that uses time and budgets, a task takes a timebox ("3 days", "20 h") and a Took entry, the time you say you spent ("2 h", "1h30", "half a day", "2 days", or in French "2 j", "demi-journée"). A day is the organisation's hours in a day, 7 h unless changed. A project created with its tasks can give each one its timebox and milestone flag in the same request, when it turns time and budgets on.

- You record only your own time, and only from your own words. An agent records it only with what you said, and never proposes or rounds a figure. From your coding agent (MCP), your own connection records it, marked as said through the coding agent.
- Without dated hours you have one entry per task: editing replaces it, clearing removes it. With dated hours, each entry has a day, today by default, never a future day.
- Nothing reminds anyone to enter time, and colleagues see only the task's total, never your part.
- **On the task and in lists.** A task of a project that uses it shows its Timebox chip and your Took field in its details, and "N h so far", the task's total. Through the API, the task (`GET /api/projects/:projectId/tasks/:taskId`) and the task lists carry `timeboxMinutes`, `realTotalMinutes` (the total, never a person's part) and `isMilestone`; a task of any other project carries none of them. The cross-project task list shows "Planned" only on those tasks.
- **Dated hours** are turned on in the project's plan. From that moment the project's lead and finance see each person's entries made on it and can correct one, to another day that is not in the future and has no entry of that person yet; the author then sees who changed it. Only entries on the dated sheet can be corrected, never a private one, your own included. An agent asked to correct an entry you may not correct is refused at once, before any approval card is raised. Like Took, a correction is a person's own statement: the agent passes your words for the new figure, and a routine or a sub-run is refused. Entries made before, including earlier the same day, stay private to their authors, and so do they after dated hours are turned off and on again. Everyone with entries is told once on Home.
- A task moved to another project takes its time with it at once, whatever moved it (the board, the API or an agent). A task moved to a project that does not use time and budgets keeps its timebox and time spent, which stop counting until it is back. A merge adds the source's time to the target, one entry per person (per day with dated hours); a merge that would put more than 744 h in one entry is refused. Entries made on a project without dated hours stay private to their authors after a move or a merge into one that uses them. A task on an invoice draft or an issued invoice made from a reconcile card cannot move to another project or be merged away: the refusal names the invoice or the draft, so Undo the card or correct the invoice first. A task left off the bill moves freely.

### A month's timebox you edited

A retainer sets each month's timebox for you when the month rolls over. If a person edits a month's timebox, for example to give next month fewer hours, that edit stays: the daily roll does not overwrite it, and the answer says that your hours were kept. A retainer write replaces your figure only when the retainer's terms changed and ask a different number, since the newer decision wins. A month you gave hours before the retainer's first write keeps them as well.

## Read a project's budget

On a project that uses time and budgets, ask the agent for its budget ("how are we doing on the portal project"). It answers in one line, planned time against real time, and a card with the milestones and the totals.

- **One line.** Real time against the planned time, in hours (days on a project billed by the day). A retainer or a day-rate project reads the month or period it is in, then the period before it and the project total ("December so far 2.5 of 6 d. November: 8 of 7 d. Project total 15.5 d real."). Its budget panel heads its figures with their period ("Time, December so far") and lists each earlier period with its real time against its timebox, then the project total, so a period's figure never reads as the whole project's. The agent's budget read carries the same periods, and gives each milestone's time in the project's unit. A fixed-price project over its timebox says how far over, and that the price does not change. A project with no timebox says there is nothing to compare.
- **Which planned time counts.** A timebox set on the whole project wins the line. Without one, the line is the sum of the top tasks' timeboxes; a task's own timebox counts and the timeboxes under it do not add to it. Milestones always show their own, in plan order (the order their tasks were numbered in).
- **Coverage.** Real time is entered by people afterwards, and not on every task. The line says on how many tasks it was entered, out of the tasks that have started or are done (on a retainer or a day-rate project, the tasks closed in its period or holding time of it, as the dated sheet counts them), and any figure built on real time reads "partial" until every one has some. Coverage is about the project, never about a person.
- **Money.** The price (on a project billed by the day or by the hour, its rate, such as "€930.00 a day"), what is invoiced (excluding VAT, net of credit notes) and, on a fixed price, what is left to invoice show only to people with `projects:money:read`; others read the hours alone. When invoices cannot be read, when no issued invoice is linked to the project yet, or when the price and the invoices are in different currencies, the answer says so instead of a figure. A reply that carries these figures is shown only to people who hold the same scope: posted from a DM into a conversation with someone who does not, it waits for you to decide, and a routine cannot post it.
- **On the project page.** The budget line sits under the project's name and the budget panel beside the board. With the money scope, its money part shows what the project's issued invoices bill (**Invoiced**, excl. VAT and net of credit notes) and, for a fixed price, what is **Left to invoice**; when that cannot be shown, it says why. Its ask box sends your question to your agent in your conversation with it and opens that conversation; a question that could not be sent stays in the box.
- **Setting the plan.** The agent sets a project's plan (basis, timebox, who bills it, dated hours) with `time_plan_set`. A request that sets nothing is refused before any approval. The basis follows the billing terms: on a project with a fixed price and no basis yet, the plan's basis becomes fixed; a fixed price with an hourly or daily basis, or a rate with a fixed basis, is refused with the terms that hold.
- **The plan in the edit form.** Edit project shows the plan as it is (how it is billed, the rate, who bills it, dated hours), read with `GET /api/projects/:projectId/time-plan`. The rate or fixed price comes back only with `projects:money:read`.
- **Before the project used it.** If tasks closed before the project started using time and budgets, the answer says so with the date. No figure changes because of it.
- **Archived tasks.** Their time is not counted, and the answer says how much is left out.

## Read a project's margin (finance)

Finance asks the agent in a DM ("what margin are we making on the portal project", or for one month). The answer is one figure: what the project is invoiced, excluding VAT and net of credit notes, minus each hour taken at the cost rate in force on that day. It needs the exact `projects:margin:read` scope, which the `finance` role holds; anyone else gets no margin, and a wildcard grant does not read it either. The refusal names the members who hold the scope, so the agent can tell you whom to ask; an agent asked on your behalf cannot read it for you.

- **For one month.** A month's margin counts the invoices for the work of that month: an invoice counts in the month its service period starts (the card's month), not the month it was issued, and its credit notes count with it. An invoice that bills no period counts in its issue month.
- **Partial.** Margin reads partial while some started or done tasks have no time entered, like the budget.
- **What it leaves out.** Overheads, expenses, subcontractors and software; time nobody entered; earned revenue (an advance is invoiced before the work); and the accuracy of the cost rates. The answer says so each time.
- **Time with no cost rate** costs nothing, and the answer says how many hours that is, never whose.
- **No figure per person.** Margin has no person parameter and no breakdown, and it stays in chat: it is not a dashboard source.
- **Invoices are read from Invoicing**, from the documents linked to the project. When they cannot be read, the answer says so and shows no cost alone.
- **One currency.** Cost rates and invoices in different currencies are never subtracted: the answer says which currencies it found and computes nothing.

### Set cost rates

A cost rate is one person's cost per hour from a date on (`cost_rate_set`, exact `projects:cost_rates:write` and `projects:margin:read`, held by `finance`), with its currency as an ISO 4217 code (EUR, USD). Finance sets it in a DM with the agent, never in a shared conversation or from a routine. A new rate applies from its date: hours before it keep the rate they had. `cost_rates_list` shows the rates, to `projects:margin:read` only. Rates are never shown on a task, a board or to a person's manager.

## Read capacity and set days off

Once a project uses time and budgets, ask the agent who is free ("who has room next week") or open **Capacity** in Projects. It lists, for one week, each person's planned time against their available time, in name order, with a note when someone has more than fits (over by more than 3 h) or has room (5 h free or more). It opens on this week; **Next week** shows the week after. Its footnote says "Days off reduce what fits."

- **Planned time comes from timeboxes only**, on projects that use time and budgets. A task with a start and a due date spreads over its working days; with a due date only it falls in that week; with no date, in the current week. Time people entered never changes capacity.
- **Available time** is hours in a day times the person's working days that week: weekdays that are not company days off or their away days, at most their days per week. A colleague's day off shows only as a smaller available figure, with no date or reason.
- **In a conversation, the card is the answer.** Asked who has room, the agent shows the week as a capacity card: each person's planned and available hours, in name order. The agent itself gets only the team's totals, so its reply points to the card and never lists or ranks people. Asked about one person ("how much does Clara have planned next week?"), it reads that person's week alone and can say their figures and tasks.
- **Who is listed.** People with planned work in that week or later. Open work assigned to someone who has left shows in one row, "Assigned to people who have left". There is no sort and no ranking.
- **No project uses time and budgets.** Capacity says so ("No project uses time and budgets") and how to turn them on in a project's settings, on the web and in the phone apps, rather than reading as a failure.
- **A week nobody has planned.** When nobody has planned work that week, the answer says so, with how many projects use time and budgets and how time gets planned (a timebox and an assignee on a task, with dates in the week), so it never reads as "nobody has room". A past week whose planned tasks are all done is not such a week.
- **Who can take a task.** Asked about one task, the answer lists people with enough room, those already working on that project first.
- **Move it in one press.** On the **Capacity** board, open a person, press **Who can take this?** on a task: the agent is asked, and the board lists the same people, each with **Move to <name>** (it needs `projects:tasks:write`). The task goes to that person with its timebox and dates unchanged, the person who had it and the person who has it now each get a line on Home, and a line at the top of the board offers **Undo**. It is your own change: nothing waits for an approval.
- **Company days off** (a day, a range or an ISO week, optionally every year) are set in **Settings > Projects > Time and budgets**, under the heading **Company days off**, or by asking the agent, with `projects:settings:admin`. The answer states the exact dates. One person's own days are away days, set from their profile or with the agent.
- **Days per week.** A person working part time sets their days per week (1 to 5) by asking the agent; a lead with `projects:capacity:write` or an admin with `kernel:users:admin` can set it for them, and the person gets a line on Home saying who did. Asked by someone without either permission, the change is refused at once, naming the permissions it needs; it never waits as an approval. No weekday or reason is stored.
- **Hours in a day** (7 by default) are set in the same settings section.
- **Read a shared calendar** (none by default) turns the whole-day events of the chosen calendar into company days off, marked "Read from: The shared calendar" in the days off list, with no event title shown, once a day, for the next twelve months. Part-day events, out of office, focus time and birthdays make no day off, a day you typed on the same date wins, and an event removed from the calendar removes its day. Nothing else is read: no one's own calendar and no country's holidays. If the calendar can no longer be read (disconnected, unticked, or its owner left), its days stay as typed days, the setting clears, and settings admins get one line on Home asking for a new calendar. The section's settings keys are `hoursPerDay` and `daysOffCalendarId`, and a day off's **Every year** switch is `yearly`; the `time_settings_set` and `days_off_set` tools take the same names.

## Read a project's dated sheet

On a project that uses time and budgets with dated hours on, its lead (the project's owner) and finance (`projects:timesheet:read`, held as such, not through `*`) can read its **Dated hours** sheet for one month: each line is a day, a person, a task and the time, with the month's total. Ask the agent ("the Atlas timesheet for October") or open the sheet's tab. Anyone else is refused, and a project without dated hours has no sheet. Only entries made after dated hours were turned on are on it. Opened on a project with dated hours off, the tab says so and that they are turned on with the **Dated hours** switch in the project's budget panel; opened by someone who is not its lead or finance, it says who sees it.

- **Name the project or its client.** The project's key or name, or its client as people say it: any case, with or without accents, part of the company's name in whole words ("Delorme" for "Maison Delorme"), or one of its contacts' full names. A client with several projects answers them all, and the agent asks which one.
- **Only on your own turn, in a DM.** The agent reads or exports the sheet only when you ask in your DM with it (or from your own coding agent). In a shared conversation, from a routine, a sub-run or a dashboard block, it is refused, so the sheet is never posted where others read it and nothing reads it on a schedule. The tools need `projects:dated_sheet:read`, which the `lead` and `finance` roles hold; the sheet's own check (its lead, or `projects:timesheet:read` held as such) still applies.

- **Read only.** The sheet has no input, sends no reminder and lists no one who has not entered time. It says "Not a legal working-time record, and it reminds nobody of anything."
- **Coverage.** The sheet says on how many of the month's tasks (those closed in the month or with time on the sheet) real time is entered. Below all of them, the sheet is partial.
- **Export PDF** and **Export CSV**, at the top of the sheet, make a file only you can open, with the same lines and total. A partial sheet asks once before it exports, and the file then carries the coverage line on the PDF's first page and in the CSV's first row.
- **Attach to invoice**, beside them, lists the project's draft invoices. Pick one and the month's sheet is exported as a PDF and filed on that draft, as you, so it goes with the invoice when it is sent. A partial sheet asks once first and is filed marked partial. A project with no draft says to create one from its planned vs done card.

## How long time is kept

The periods are fixed; there is no setting to change them.

- **Time entries.** An entry keeps its person for 36 months after the day it was worked. Then, once a month, its cost is fixed at the rate that applied that day and its person is removed: the project's totals and its cost stay the same. The job goes by the entry's date alone and reads nothing else.
- **Reconcile proposals.** A proposed card nobody touched for 30 days is deleted, with the cards it drew.
- **Away days.** A person's away range is deleted 90 days after its last day.
- **Files you export.** A sheet exported as a PDF or CSV is a copy, apart from the entries. A copy sent with an invoice follows that invoice's legal retention, and removing a person from the entries later does not change it.

A person's own entries, away days and days per week are in their data subject export, without anyone else's.

## Lines on Home

The time and budgets lines sit together on Home under **Time and budgets**, quietly: no count and no urgent colour. Nothing ever reminds anyone to enter time, and a missing entry never raises anything.

- **More planned than fits.** When someone has more than 3 h more planned than fits in the current week, the leads of the projects holding that work (the project's owner and the people working on it who hold `projects:capacity:read`) get one line, never the person. It comes once per person and week; **Not now** hides it for the rest of the week, and the week's end retires it.
- **Month close.** On the last working day before a month's last day, the person who bills a project (its biller, else its owner) gets one line for each daily, hourly or retainer project with nothing reconciled for that month yet. It shows that day only and does not come back if missed. When you already asked for that month's card and left it proposed, the line opens that card in its conversation; otherwise it opens the project. Once the month is drafted, the draft's issue approval is the month's one item; a draft discarded or set aside for a newer card brings the line back on its day.
- **A fixed price nothing bills yet.** A live fixed-price project with no quote, billing plan or invoice linked to it gets one calm line under **Invoicing** on Home, for each person who can bill (`invoicing:documents:write`), once its work started (time entered or a task done) or a month after it was set up. The line gives its price (to readers of project money), when its work started, and opens its billing plan page in Invoicing. It leaves as soon as a quote, a plan step or an invoice of the project exists, or the project is archived; a rejected, expired, voided or cancelled document does not count.
- **Milestones to invoice.** On a project billed from a billing plan, done milestones with no invoice make one line for the project, naming every such step. Drafting the milestone's or the advance's invoice takes it down at once, and it stays down while a draft of the project waits. An advance is refused once the project's final is drafted, and the final deducts only what remains of each advance after its credit notes. On a project billed by the day or the hour, an advance outside a billing plan is refused: planned vs done deducts no advance, so take one through a billing plan.

## Reconcile a project's month

On a project that uses time and budgets, ask your agent in your DM with it, or your own coding agent, to reconcile a period ("reconcile Atlas October"). The agent reads the period's closed tasks, then the traces you can read yourself (commits, meetings, notes, mail), and proposes a card of lines: what was planned, what was spent and what to bill.

- **Only on your own turn, in a DM.** A routine, a sub-run, a job or a shared conversation is refused. Opening a saved card or changing one of its lines through the agent is refused in a shared conversation too. The agent reads only what you can read, so the card says what it did not see, and that someone else may see more.
- **The server works out every figure.** A line groups tasks and says why; its planned time comes from the tasks' timeboxes, its real time from what people entered, and its bill by a fixed rule: a planned line bills what was planned, never more; a line not in the plan bills nothing; a retainer bills what was spent. Nothing a commit or a note says changes a figure.
- **In the plan or not comes from the tasks.** A line is in the plan when at least one of its tasks has planned time in the period, and its plan is the sum of theirs. Any other line is not in the plan and bills nothing until you bill it. Only on a daily or hourly project with no planned time in the period at all does a line bill the time spent on it.
- **Over the plan.** The card reads "Over the plan" when it bills more than the period's plan, however the lines are grouped, or when work in the plan took longer than planned (it still bills the plan).
- **No one is named.** A line that names a member of the team is refused; a client's own contact may be named. Tasks the client's own people did can be left out, and every other task of the period appears, in "Other closed tasks" if no line lists it.
- **An estimate is not time.** Where no time was entered, the agent may show an estimate tied to a proof, marked `~`. It never counts as time spent, in the budget, the coverage or the bill.
- **What you cannot open stays off.** A meeting from a colleague's personal calendar, or a document not shared with you, cited as proof is dropped from the card, and the card lists Calendar or Knowledge as not seen. When you cannot read GitHub or GitLab, the agent is not told which repositories the project uses: the period's facts and the card both list that host as not seen, so the agent never takes it for a project with no repository.
- **Work for another client.** A line of one task done for another client, with that client's project named, offers "Move it to" that project's key on the card; the click moves the task there. A project you cannot open is refused when the card is saved.
- **Only you see it.** The card stays yours while it is a proposal. Asking again with nothing changed returns the same card; a change updates it. Asked after the period ended, the card says the invoice issues with today's date.
- **A period already on an invoice.** Asked again once the period is drafted or invoiced, the period's facts say so and the agent shows the stored card, whoever made it: its billed lines are locked, and work of the period done since goes on the next card.
- **Where the card lives.** The card is in your conversation with the agent; ask it again ("show me the saved reconcile for Atlas") to open it. Its actions are changing a line, **Connect GitHub**, **Move it to** another project and **Create invoice**.
- **Proof on a line.** A line shows at most three proofs; when it has more, the last chip counts the rest ("+2").
- **Lines not in the plan.** The card's note counts them and says nothing is asked of you about them: each is left off the bill until you change its line to bill it.
- **Offer it as a change request.** With the Agreements app on, each line not in the plan on a proposed card offers **Offer it as a change request**: the click asks your agent, in fixed words naming only the line, to prepare a change request for it.

## Create the invoice from the card

With Invoicing on, a card of a daily or hourly project shows the VAT and the total including it, priced by Invoicing, and a **Create invoice** button. There is no accept step: Create invoice is it.

- **What to set first.** When something is missing (the issuer profile in Invoicing settings, or a role that can read it: without `invoicing:settings:read` the card says the profile cannot be read with your role, the project's company, its rate or its currency, or a billing contact on the company), the card has no Create invoice and says what to set. The invoice goes to the company's billing contact: a contact of the company with a billing address, else the company's main contact. A fixed-price project and a project billed from a billing plan are not invoiced from the card.
- **A retainer month.** A month with no work still has its invoice: its facts say so, and its card is saved with no lines. Its draft bills the fee alone and issues: only work the draft bills has to stay reserved for it, so a line left off, set to 0, or undone and created again never keeps the fee from issuing. A draft refused because its card changed says to press **Undo**, then **Create invoice** again. On a retainer project the card is priced and drafted from the retainer's recurring schedule: its fee, and the hours above the month's included hours at the overage rate. The overage can be waived for that month only: a month above its hours also shows **Create invoice without this month's overage**, and the card then says "Waived by you this month". The card's time lines carry no amount; a note says what the fee includes, the hourly rate above it and the hours used. A month the schedule's month-end run already billed has no **Create invoice**: the card says the schedule bills it, and Create is refused, and so is a month already on the draft of another card, which gets nothing added. A month whose invoice was credited in full is drafted again from a new card. A task on a card's draft or invoice cannot move or merge; the refusal names the invoice only to someone who can read invoices. While a retainer bills a project, time and budgets cannot be turned off on it: the refusal names the schedule to end or change first. Nor can the project be archived while its retainer still has a month to bill: the refusal says through which day, and the project can be archived once that month has passed after the schedule ended. A project whose billing plan still has steps not invoiced cannot switch to a rate.
- **Before the period ends.** A period can be invoiced while it runs: its card, the draft's approval and the card's answer say it is not over and when it ends. A period that has not begun has no **Create invoice**, and Create is refused for it.
- **Work closed after the invoice.** Work of an invoiced period closed (or dated into it) after its invoice is never lost: `reconcile_facts` lists it in `unbilledEarlier`, and the next card lists it by itself ("Earlier work, closed after its invoice") when no line names it. Work in the plan bills its plan; work not in the plan is listed for you to bill, and work in the plan above or under work already on a card is listed at 0. A task on a day no card covers is listed the same way ("Earlier work, on no invoice yet"). On a retainer it is the hours of the month its invoice did not count: see [Bill a monthly retainer](recurring.md#bill-a-monthly-retainer).
- **Every minute counts once.** By the day or the hour, a line counts the minutes of the tasks it names and of the work under them that no other line names and no earlier card counted. Time entered afterwards is listed by the next card, whatever day it is dated: "Time entered after its invoice" on a task a card billed, "Time entered since a card left its task off" on a task whose line billed 0 (a task closed before its time was entered, for one), "Earlier work, its invoice credited since" on one whose invoice was credited in full. What you set to 0 is not offered again unless a line names it, and what a card credited in full had left off counts no more. A task left out of its own period's card as the client's own work stays out with its later time, unless a line names it; left out of a later card, only the time left out does. A task billed by its plan is never billed by its time: its time, and that of the work under it, moves the margin.
- **What a plan's line leaves out.** A planned line bills its plan less the time of it worked inside a retainer's fee, and less what another line or an earlier invoice bills of the work under it, never below 0. The line says how much and why; change it to bill more.
- **Time taken off billed work.** When time billed on a task is moved to another task, reduced or deleted, as much comes off what the next card bills in the same retainer month, or in the project by the day or the hour. The line shows its time, says how much was taken off, and you can raise it. It comes off once.
- **A project billed another way since.** A month the retainer was invoiced for stays the retainer's: its closed tasks and its time are never billed by the day or the hour, and its later hours bill as the retainer's on the next card, beside that card's own lines. Work of a period billed by the day that a retainer's card cannot bill, the hours entered for days outside the retainer's months (of a task still open, for one), and a retainer's later hours on a project with a fixed price, are said on the card with what they are: bill them by hand with an invoice in Invoicing. Earlier hours that stay within what their retainer included, on a month that bills no retainer, have nothing to bill, and the card says so.
- **Time entered while a card is open.** Create reads the time again. When a line's time, or what its bill leaves out, moved since the card was drawn, nothing is created: the card is brought up to date (a bill you set stays) and shown, and Create is pressed on it.
- **What Create does.** One draft invoice of the card's billed lines, with its activity report, and no number: the number is taken only when a person issues it. Its issue approval goes to the people who can approve invoices (`invoicing:approve`); writing drafts (`invoicing:documents:write`) does not decide it. The card collapses to one line: "Draft made, not issued yet, €7,812.00 incl. VAT" when you can issue invoices yourself, "Draft made, waiting for finance to issue it" when you cannot. Pressing it twice, or again after a timeout, makes one draft. A card changed since it was drawn is refused with the latest card.
- **Dated hours.** On a project with dated hours, Create also files the month's dated sheet on the draft, beside the report, marked partial when the sheet is. Projects hands Invoicing only the sheet it exported for you in that same step, never another file.
- **What the draft keeps.** The draft's currency, type and link to its card cannot be changed, and neither can the lines that deduct an advance; the other lines can. A billed line with no task and no proof counts as billed by itself, so it is never billed twice.
- **Undo.** Before the draft is issued, **Undo** on that line discards the draft, uses no number, frees the card's work and brings the card back. A draft discarded in Invoicing brings the card and the month's Home line back too. Undo discards only the draft the card made, at once. Issuing a draft that was discarded meanwhile issues nothing and uses no number. When a newer card of the same person and period exists, a discarded draft's old card is set aside and Undo shows the newer one. Undo, the issue and corrections still work on a project that stopped using time and budgets.
- **After issue.** The card's lines are locked: a change goes through a credit note. Asking again for that month shows the invoiced card; work of that period done since goes on the next card. Asking again while the draft waits shows the drafted card to anyone who can read it, and a time-spent note stays its author's.
- **Not from an agent.** The agent never creates or issues the invoice: a person creates it on the card. Over your own coding agent, the invoice is created from the card in Liaison, never from the terminal: the coding agent gives you the card's link, which opens the card on its own page in Liaison with **Create invoice** on it. While your own card of a project waits with no invoice, asking the agent to draft an invoice for that project makes no second draft: the agent points you to the card, whose **Create invoice** drafts it, and anything else the project bills goes on that draft once it exists.
- **One figure.** A line's amount is its quantity rounded to two decimals of its unit, as the invoice line holds it, times the rate: 11 h on a 7 h day is 1.57 d, at €930.00 a day €1,460.10, on the card, its claim and the invoice alike.
- **Correct a billed line.** Once the invoice is issued, a line that billed too much ("data export was 2.5 days, not 3") is corrected by a credit note citing the invoice's number and date, for the difference at the line's rate, in the credit note series (`credit_note_from_reconcile`, which needs `invoicing:documents:write`). An agent's or a coding agent's correction waits for the approval of a person who holds `invoicing:approve`; your own click issues it at once. It is checked again when approved, so a line already corrected is not credited twice. The invoice is never changed: the activity report gets a corrected version linked to the credit note, and the project's billed figure moves only when the credit note issues. A correction that would bill more is refused (bill it on next month's card or a new invoice), and so is one above what remains of the invoice. When the invoice is fully credited, the card's work can be billed again. Time entered after the issue changes the margin only. If the project does not hear of a partial credit, its hourly check records the line's billed figure from the credit notes.

## Roles and scopes

| Role | Scopes |
|---|---|
| `member` | `projects:projects:read`, `projects:tasks:read`, `projects:tasks:write` |
| `sales` | `member` plus `projects:deals:read` and `projects:deals:write` (deal amounts) |
| `lead` | `member` plus `projects:projects:write`, the deal scopes, `projects:money:*`, `projects:reconcile:*`, `projects:capacity:*` and `projects:dated_sheet:read` |
| `finance` | `member` plus `projects:money:*`, `projects:reconcile:*`, `projects:margin:read`, `projects:cost_rates:write`, `projects:timesheet:read`, `projects:dated_sheet:read` and `projects:capacity:read` |
| `admin` | `lead` plus `projects:settings:admin` and `projects:labels:admin` |

`projects:money:read` and `projects:money:write` read and set a project's billing terms (rate or fixed price). `projects:reconcile:read` reads a reconciliation once it has left its creator's proposal, and `projects:reconcile:write` reconciles a project's period. `projects:dated_sheet:read` opens the dated sheet's tools and corrections, for the projects you lead (or all of them with `projects:timesheet:read`). `projects:approve` decides the approvals gated project tools raise. See the [scope reference](../reference/scopes.md) and [roles](../admin/roles.md).

## What agents can do

| Tool | What it does | Approval |
|---|---|---|
| `search`, `get` | Find and read projects and tasks. `search` with `involvedWithinDays` (1 to 90) returns only the tasks you were recently involved in, each with the reason. `search` leaves deleted tasks out unless you ask for them with `archived`, and marks them when they are included | No |
| `createProject` | Create a project with up to 20 tasks | No |
| `update_project` | Edit a project's name, description, group, icon, colour or key (the key only while the project has no task) | No |
| `instantiate_template` | Create a project from a stored template: its statuses, fields and tasks | No |
| `template_save`, `templates_list` | Save a project template (also from an existing project) and list them | No |
| `fields_set` | Set a project's task fields | No |
| `create` | Create a task in a project | No |
| `update` | Update a task | No |
| `move` | Move a task within or between projects | No |
| `delete` | Delete a task and its subtasks (to the trash) | Yes |
| `merge` | Merge one task into another | Yes |
| `add_dependency` | Make one task block another | No |
| `tasks_byAssignee`, `tasks_byProject`, `attentionItems`, `portfolio_rollup` | Task lists per person or project, your overdue and blocked work, a cross-project rollup | No |
| `deals_pipeline_create`, `deals_search`, `deals_update`, `deals_rollup`, `deals_followup_candidates` | Create a sales pipeline, find and change deals, and sum them per stage, owner or month. See [Track deals on a pipeline](../sales/deals.md) | No |
| `comment`, `comments` | Write and read a task's discussion. `comment` takes `mention`: the people the comment is for, by person id; each is mentioned and told. A name written in the comment tells nobody. | No |
| `status_add`, `status_update` | Add or change a status column | No |
| `status_delete` | Delete an empty status column | Yes |
| `checklist_get`, `checklist_add_items`, `checklist_update_item`, `checklist_set_validation` | Read and edit checklists and record validations | No |
| `checklist_remove_item` | Remove a checklist item | Yes |
| `labels.list` | List the label groups and their values (`includeArchived` adds archived ones) | No |
| `labels.create`, `labels.update`, `labels.archive` | Create, rename, reorder, archive or restore a label group or value (needs `projects:labels:admin`) | No |
| `webhook_info` | Read the CI webhook setup | No |

To label a task, an agent passes `labels` to `create` or `update`: a map of group name to value name, such as `{"Nature": "bug"}`. `null` clears the task's own value, and groups left out are untouched. A name that does not exist, an archived value, or a value of another group refuses the whole call with `label_not_found` or `label_archived`, and the message lists the valid values. `bulkUpdate` with `operation: "setLabels"` does the same for many tasks. Every task an agent reads carries `labels`, with whether each value is inherited and from which task key.

An agent sets field values with `fields` on `create` and `update` (`null` empties a field), and `tasks_byProject` filters on them with `fields`: a value, a list of values, or `null` for an empty field. Each task row carries its `fields` and `statusEnteredAt`.

`tasks_byProject` takes a `labels` filter (one value per group, `__none__` for no value). With `terminal: true`, `completedAfter` (inclusive), `completedBefore` (exclusive) and `countOnly: true`, `totalCount` is the number of tasks of the project completed in that window with that label. Call it once per value and week for a weekly count.

In a task's discussion, the agent knows which task the conversation is about: its key, title and project. Ask it there to break the task into subtasks and it files them under that task.

See the [agent tool reference](../reference/agent-tools.md).

## Read and send a project's client reports

A project of a client company shows a **Client reports** line once it has a report, with how many wait for a person. Only someone who may read client reports (`projects:reports:read`) sees it; for anyone else the project page does not ask for them. Open it and pick a week: the report shows as the client will read it, and under **For your team only** what was left out on purpose and what it was read from. **Edit** and **Save the draft** change a waiting report; **Send to the client** asks for the send, and the answer says whether it was sent or waits for approval.


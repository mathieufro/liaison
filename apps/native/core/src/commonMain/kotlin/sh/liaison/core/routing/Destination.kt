// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import sh.liaison.core.server.ServerOrigin

/** A screen of the app a link or a push can open. */
sealed interface Destination {
    /** Home: the attention feed. */
    data object Home : Destination

    /** The conversations list (web `/chats`). */
    data object ThreadsList : Destination

    /**
     * A conversation (web `/threads/<id>`). [replyRootId]: the reply thread to open (a
     * push for a reply); [focusMessageId]: the message to bring into view.
     */
    data class Thread(
        val threadId: String,
        val replyRootId: String? = null,
        val focusMessageId: String? = null,
    ) : Destination

    /** The node sessions list (web `/sessions`). */
    data object SessionsList : Destination

    /** A node session (web `/sessions/<id>`, a session push). */
    data class Session(val sessionId: String) : Destination

    /** The approvals list (web `/approvals`). */
    data object ApprovalsList : Destination

    /** One approval request (attention `kernel/approval_request/<id>`): it opens over Home. */
    data class Approval(val approvalId: String) : Destination

    /**
     * Any other attention item (web `/?route=attention/<app>/<type>/<id>`): an entity such
     * as a task, optionally with the thread and message of its discussion to bring into view.
     * [entityId] is decoded (exactly once) and identifier-safe.
     */
    data class AttentionEntity(
        val app: String,
        val entityType: String,
        val entityId: String,
        val threadId: String? = null,
        val messageId: String? = null,
    ) : Destination

    data object Work : Destination

    data object Settings : Destination

    data object Search : Destination

    data object Help : Destination

    /**
     * A web view path of the server the native app has no screen for (an app's view such
     * as `/invoicing/run/<id>`, a dashboard): opened on that server as is. Every segment
     * is identifier-safe; no query, no fragment.
     */
    data class AppView(val path: String) : Destination

    /**
     * An app's settings page (web `/settings/apps/<app>`, `?section=<id>` scrolls to one
     * section): the declarative sections the person sees, drawn natively.
     */
    data class AppSettings(val app: String, val section: String? = null) : Destination

    /**
     * A connections or AI section of Settings (web `/settings/computers[/<id>]`, `/settings/nodes`,
     * `/settings/connected-tools`, `/settings/connectors[?open=<app>]`, `/settings/connectors/mcp/<id>`,
     * `/settings/ai-models`, `/settings/ai/agent-behavior`): [section] is a
     * [sh.liaison.core.connections.ConnectionsSection] id; [itemId] a computer, a connector app,
     * or `mcp:<id>` for an organization MCP server.
     */
    data class ConnectionSettings(val section: String, val itemId: String? = null) : Destination

    /** The tickets inbox (web `/tickets`): its smart views, inboxes and search. */
    data object TicketsInbox : Destination

    /** One ticket (web `/tickets/<id>`, attention `tickets/ticket/<id>`, a ticket push). */
    data class Ticket(val ticketId: String) : Destination

    /** The projects home (web `/projects`): the directory and the cross-project task list. */
    data object ProjectsHome : Destination

    /** One project's board (web `/projects/<id>`, attention `projects/project/<id>`). */
    data class Project(val projectId: String) : Destination

    /**
     * One task (web `/projects/tasks/<id>`, attention `projects/task/<id>`, a task push):
     * the screen finds its project and keeps it underneath.
     */
    data class Task(val taskId: String) : Destination

    /** The capacity board (web `/projects/capacity`). */
    data object ProjectsCapacity : Destination

    /** A project's dated hours (web `/projects/timesheet/<projectId>`). */
    data class ProjectTimesheet(val projectId: String) : Destination

    /** A planned vs done card (web `/projects/reconcile/<reconciliationId>`). */
    data class ProjectReconcile(val reconciliationId: String) : Destination

    /** A project's automations (web `/projects/automations/<projectId>`). */
    data class ProjectAutomations(val projectId: String) : Destination

    /** The dashboards index (web `/dashboards`): the person's, the team's, and the tables. */
    data object Dashboards : Destination

    /**
     * One dashboard (web `/dashboard/<id>`, attention `kernel/dashboard/<id>`), optionally with
     * the range a link carries (`?range=&from=&to=&compare=`, each part already checked: a
     * bad one is left out, so the dashboard opens on its own for that part). Read the parts
     * with [sh.liaison.core.dashboards.DashboardTime.linkChoice] of [rangeQuery].
     */
    data class Dashboard(val dashboardId: String, val rangeQuery: String? = null) : Destination

    /** A dashboard table (web `/dashboard-table/<id>`, attention `kernel/dashboard_table/<id>`). */
    data class DashboardTable(val tableId: String) : Destination

    /**
     * One agent's page (web `/agents/<handle>[/<tab>]`; `/agents` is the person's own agent,
     * [handle] `self`). [tab]: the sub route (`skills`, `routines`, `memory`, `knowledge`,
     * `activity`, `settings`), null for Overview; a tab the person may not open lands on
     * Overview. [handle] has no leading `@`.
     */
    data class Agent(val handle: String = "self", val tab: String? = null) : Destination

    /** The calendar (web `/calendar`): the phone agenda, the tablet month / week grids. */
    data object Calendar : Destination

    /**
     * One event (web `/calendar/event/<id>`, attention `calendar/event/<id>`): [eventId], or
     * `<series id>~<occurrence start>` for one occurrence of a series (read it with
     * `sh.liaison.core.calendar.EventLink.parse`). It opens with the calendar underneath.
     */
    data class CalendarEvent(val eventId: String) : Destination

    /** Mail (web `/mail`): the folders and the list. */
    data object Mail : Destination

    /** One mail conversation (web `/mail/<id>`, attention `mail/conversation/<id>`), with the list underneath. */
    data class MailConversation(val conversationId: String) : Destination

    /**
     * An invitation to the link's workspace (web `/register?token=<token>`, S13a): the
     * invited person accepts it in that server's join flow, then signs in. [token] is the
     * invite's base64url token, exactly as the link carries it.
     */
    data class Join(val token: String) : Destination

    /** Knowledge home (web `/knowledge`): the folder tree, recent pages, search. */
    data object KnowledgeHome : Destination

    /** One page (web `/knowledge/documents/<id>`, attention `knowledge/document/<id>`). */
    data class KnowledgeDocument(val documentId: String) : Destination

    /** One folder (web `/knowledge/folders/<id>`). */
    data class KnowledgeFolder(val folderId: String) : Destination

    /** A remote document linked into Knowledge (web `/knowledge/sources/<id>`). */
    data class KnowledgeSource(val linkId: String) : Destination

    /** Import from Notion (web `/knowledge/import`). */
    data object KnowledgeImport : Destination

    /** Add a synced source (web `/knowledge/settings/synced-sources/add`), above the synced sources settings. */
    data object KnowledgeSyncedSourceAdd : Destination

    /** The people list (web `/contacts`). */
    data object ContactsList : Destination

    /** One contact (web `/contacts/<id>`, attention `kernel/contact/<id>`). */
    data class Contact(val contactId: String) : Destination

    /** The companies list (web `/contacts/companies`). */
    data object CompaniesList : Destination

    /** One company (web `/contacts/companies/<id>`, attention `kernel/company/<id>`). */
    data class Company(val companyId: String) : Destination

    /**
     * The signed-in signer's own Read and sign (web `/sign/<id>`, attention
     * `kernel/client_action/<id>`): the screen asks the server for its link token.
     */
    data class ClientAction(val actionId: String) : Destination

    /**
     * An app's entity panel (web `/detail/<app>/<entity>/<id>`): [entityId] is the id segment
     * percent-decoded once (a GID keeps its `:` and `/`); a refund's `<orderId>:<id>` segment
     * is split back into [orderId] and [entityId], each decoded. The app decides where it
     * opens: an in-tree entity on its own screen, an add-on's in the app container.
     */
    data class Detail(
        val app: String,
        val entity: String,
        val entityId: String,
        val orderId: String? = null,
    ) : Destination

    /**
     * An admin section of Settings (web `/settings/admin/{users,roles,org,documents}[/<id>]`,
     * `/settings/usage`, `/settings/system`): [section] is a
     * [sh.liaison.core.admin.AdminSection] id, [itemId] a person, role or template.
     */
    data class AdminSettings(val section: String, val itemId: String? = null) : Destination
}

/** What a link or a push asks the app to do. */
sealed interface RouteResult {
    /**
     * Open [destination] on [server] (null: the current server, or the one the user signs
     * in to next) with [backStack] (root first, [destination] last), so back returns to the
     * item's list. [switchesServer]: a push from another server this device is signed in
     * to; the app makes it current first.
     */
    data class Open(
        val server: ServerOrigin?,
        val destination: Destination,
        val backStack: List<Destination>,
        val switchesServer: Boolean = false,
    ) : RouteResult

    /**
     * The link names a server other than the current one (spec S12): show a confirm
     * screen with [target]'s host, plus the "not a Liaison Cloud address" hint when
     * [isLiaisonCloud] is false. Never a silent switch. On confirm: [then], when the link
     * also named a screen; else the server's sign-in (or Home when [known]).
     */
    data class ConfirmServerSwitch(
        val target: ServerOrigin,
        val isLiaisonCloud: Boolean,
        /** This device is already signed in to [target]. */
        val known: Boolean,
        val then: Open?,
    ) : RouteResult

    /** Not a link this app routes: dropped, silently (fail closed). */
    data object Ignored : RouteResult
}

/** Where the app is when a link arrives. */
data class RouterContext(
    val currentServer: ServerOrigin?,
    /** Servers this device holds a session for (a push from one of them may switch). */
    val signedInServers: Set<ServerOrigin> = setOfNotNull(currentServer),
    /** Debug or emulator builds only: a `connect` link may name plain http to the emulator host. */
    val allowEmulatorHost: Boolean = false,
)

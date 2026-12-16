// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import sh.liaison.core.server.ServerOrigin

/**
 * Links and push taps to a [RouteResult] (spec S12, S18, A3). A port of the Capacitor
 * app's `apps/mobile/src/deep-link.ts` (same grammar, same fail-closed rules) plus the
 * `https://<workspace>.liaison.sh/...` universal links of Cloud hosts and the
 * `liaison://connect?server=` link the Capacitor app answered in onboarding.
 *
 * FAIL CLOSED: a link is attacker reachable (any page can navigate to one), so only the
 * exact shapes below route, read off the RAW text (a URL parser would normalize
 * `thread/../../x` into a well-formed path); everything else is [RouteResult.Ignored].
 *
 * - `liaison://thread/<id>`, `liaison://session/<id>`; id `[A-Za-z0-9_-]{1,64}`, no
 *   query, no fragment.
 * - `liaison://attention/<app>/<type>/<id>[?thread=<id>&message=<id>]`: the web's
 *   notification route grammar; the entity id is percent-decoded exactly once and must
 *   then be identifier-safe. `kernel/approval_request/<id>` is an [Destination.Approval].
 * - `liaison://connect?server=<origin>`: always [RouteResult.ConfirmServerSwitch].
 * - `https://<label>.liaison.sh/<web path>` (A3): `/threads/<id>`, `/sessions[/<id>]`,
 *   `/chats`, `/approvals`, `/work`, `/settings`, `/search`, `/help`, `/` and
 *   `/?route=attention/...`, an invitation `/register?token=<token>` as
 *   [Destination.Join], `/tickets[/<id>]`, `/calendar` and `/calendar/event/<id>`, `/mail[/<id>]`, and any other view path as [Destination.AppView]. The paths the
 *   server keeps in the browser (API, socket, sign-in, signup, payment, assets) are
 *   refused, as its app link files exclude them. A host
 *   other than the current server's asks first ([RouteResult.ConfirmServerSwitch]).
 *   An https link to any other host is not this app's (self-hosted servers bounce through
 *   `liaison://`).
 *
 * Custom-scheme links name no server: they open on the current one.
 */
object Router {
    fun route(link: String, context: RouterContext): RouteResult {
        if (link.startsWith(CONNECT_PREFIX)) return routeConnect(link, context)
        if (link.startsWith(SCHEME)) {
            val destination = parseCustomScheme(link) ?: return RouteResult.Ignored
            return open(context.currentServer, destination)
        }
        routeOwnServer(link, context)?.let { return it }
        if (link.length >= HTTPS.length && link.regionMatches(0, HTTPS, 0, HTTPS.length, ignoreCase = true)) {
            return routeUniversal(link, context)
        }
        return RouteResult.Ignored
    }

    /**
     * A web link of the workspace the app is in (any host, self-hosted included, http only
     * where the current server is the debug build's loopback or emulator host): the screen
     * its path names, on that server, never a switch. Null when the link is not one of the
     * current server's, so the other rules decide.
     */
    private fun routeOwnServer(link: String, context: RouterContext): RouteResult? {
        val server = context.currentServer ?: return null
        val origin = server.origin
        if (link.length < origin.length || !link.regionMatches(0, origin, 0, origin.length, ignoreCase = true)) return null
        val rest = link.substring(origin.length)
        // `https://host:443x` is another origin: the origin ends at the path, query or end.
        if (rest.isNotEmpty() && rest[0] != '/' && rest[0] != '?') return null
        val destination = parseWebPath(rest) ?: return RouteResult.Ignored
        return open(server, destination)
    }

    /**
     * A notification tap (APNs userInfo or FCM data, values as strings; grounding §4):
     * `deepLink` names the screen, `server` the origin that sent it, `replyRootId` and
     * `messageId` the reply thread and message. A push from the current server opens
     * there; from another server this device is signed in to, it switches first (the
     * user tapped that server's notification); from a server it does not know, nothing.
     * A payload without `server` (an older server) is the current server's.
     */
    fun routePush(payload: Map<String, String>, context: RouterContext): RouteResult {
        val link = payload["deepLink"] ?: return RouteResult.Ignored
        if (!link.startsWith(SCHEME) || link.startsWith(CONNECT_PREFIX)) return RouteResult.Ignored
        var destination = parseCustomScheme(link) ?: return RouteResult.Ignored
        if (destination is Destination.Thread) {
            val replyRootId = payload["replyRootId"]?.takeIf { LINK_ID.matches(it) }
            val messageId = payload["messageId"]?.takeIf { LINK_ID.matches(it) }
            destination = destination.copy(replyRootId = replyRootId, focusMessageId = messageId)
        }
        val named = payload["server"]
        val server =
            if (named == null) {
                context.currentServer
            } else {
                parseServer(named, context.allowEmulatorHost) ?: return RouteResult.Ignored
            }
        return when {
            server == null || server == context.currentServer -> open(server, destination)
            server in context.signedInServers -> open(server, destination, switchesServer = true)
            else -> RouteResult.Ignored
        }
    }

    /** The back stack a destination opens with: root first, the destination last. */
    fun backStackFor(destination: Destination): List<Destination> =
        when (destination) {
            Destination.Home, Destination.ThreadsList, Destination.Work, Destination.Settings, is Destination.Join -> listOf(destination)
            is Destination.Thread -> listOf(Destination.ThreadsList, destination)
            is Destination.Session -> listOf(Destination.SessionsList, destination)
            Destination.TicketsInbox -> listOf(destination)
            is Destination.Ticket -> listOf(Destination.TicketsInbox, destination)
            is Destination.AppSettings -> listOf(Destination.Settings, destination)
            is Destination.AdminSettings ->
                if (destination.itemId == null) listOf(Destination.Settings, destination)
                else listOf(Destination.Settings, Destination.AdminSettings(destination.section), destination)
            Destination.ProjectsHome -> listOf(Destination.Work, destination)
            is Destination.Project, is Destination.Task, Destination.ProjectsCapacity, is Destination.ProjectReconcile ->
                listOf(Destination.Work, Destination.ProjectsHome, destination)
            is Destination.ProjectTimesheet -> listOf(Destination.Work, Destination.ProjectsHome, Destination.Project(destination.projectId), destination)
            is Destination.ProjectAutomations -> listOf(Destination.Work, Destination.ProjectsHome, Destination.Project(destination.projectId), destination)
            Destination.Dashboards -> listOf(Destination.Work, destination)
            is Destination.Dashboard, is Destination.DashboardTable -> listOf(Destination.Work, Destination.Dashboards, destination)
            is Destination.Agent -> listOf(Destination.Work, destination)
            Destination.Calendar -> listOf(destination)
            is Destination.CalendarEvent -> listOf(Destination.Calendar, destination)
            Destination.Mail -> listOf(destination)
            is Destination.MailConversation -> listOf(Destination.Mail, destination)
            Destination.ContactsList -> listOf(Destination.Work, destination)
            is Destination.Contact -> listOf(Destination.Work, Destination.ContactsList, destination)
            Destination.CompaniesList -> listOf(Destination.Work, Destination.ContactsList, destination)
            is Destination.Company -> listOf(Destination.Work, Destination.ContactsList, Destination.CompaniesList, destination)
            Destination.KnowledgeHome -> listOf(Destination.Work, destination)
            is Destination.KnowledgeDocument, is Destination.KnowledgeFolder, is Destination.KnowledgeSource, Destination.KnowledgeImport ->
                listOf(Destination.Work, Destination.KnowledgeHome, destination)
            Destination.KnowledgeSyncedSourceAdd ->
                listOf(Destination.Settings, Destination.AppSettings("knowledge", "synced-sources"), destination)
            is Destination.ConnectionSettings ->
                if (destination.itemId == null) listOf(Destination.Settings, destination)
                else listOf(Destination.Settings, Destination.ConnectionSettings(destination.section), destination)
            else -> listOf(Destination.Home, destination)
        }

    // ---- liaison:// ----------------------------------------------------------------------

    /** The screen a `liaison://` link names, or null (fail closed). */
    fun parseCustomScheme(link: String): Destination? {
        if (link.startsWith(ATTENTION_PREFIX)) return parseAttention(link.substring(ATTENTION_PREFIX.length))
        for ((prefix, make) in ID_ROUTES) {
            if (!link.startsWith(prefix)) continue
            val id = link.substring(prefix.length)
            return if (LINK_ID.matches(id)) make(id) else null
        }
        return null
    }

    /** `<app>/<type>/<id>[?thread=<id>&message=<id>]`, the web resolver's grammar. */
    private fun parseAttention(rest: String): Destination? {
        val queryAt = rest.indexOf('?')
        val path = if (queryAt == -1) rest else rest.substring(0, queryAt)
        val query = if (queryAt == -1) "" else rest.substring(queryAt)
        var threadId: String? = null
        var messageId: String? = null
        if (query.isNotEmpty()) {
            val focus = FOCUS_QUERY.matchEntire(query) ?: return null
            threadId = focus.groupValues[1].takeIf { LINK_ID.matches(it) } ?: return null
            messageId = focus.groupValues[2].takeIf { LINK_ID.matches(it) } ?: return null
        }
        if (path.contains('#')) return null
        val match = ATTENTION_PATH.matchEntire(path) ?: return null
        val (named, type, rawId) = match.destructured
        val entityId = safeEntityId(rawId) ?: return null
        // A link written before an app's id changed names its old id (AppRenames).
        return entityDestination(AppRenames.currentAppId(named), type, entityId, threadId, messageId)
    }

    /**
     * Where one record opens (an attention link, a search hit): its native screen when the app
     * has one (ticket, task, project, event, mail conversation, knowledge page or folder,
     * contact, company, approval, Read and sign, dashboard), else an [Destination.AttentionEntity]
     * the app shows as "elsewhere". [entityId] must already be identifier-safe.
     */
    fun entityDestination(app: String, type: String, entityId: String, threadId: String? = null, messageId: String? = null): Destination {
        if (app == "tickets" && type == "ticket" && threadId == null && LINK_ID.matches(entityId)) return Destination.Ticket(entityId)
        if (app == "projects" && threadId == null && LINK_ID.matches(entityId)) {
            when (type) {
                "task" -> return Destination.Task(entityId)
                "project" -> return Destination.Project(entityId)
            }
        }
        if (app == "calendar" && type == "event" && threadId == null && EVENT_LINK_ID.matches(entityId)) return Destination.CalendarEvent(entityId)
        if (app == "mail" && type == "conversation" && threadId == null && LINK_ID.matches(entityId)) return Destination.MailConversation(entityId)
        if (app == "knowledge" && threadId == null && LINK_ID.matches(entityId)) {
            when (type) {
                "document" -> return Destination.KnowledgeDocument(entityId)
                "collection", "folder" -> return Destination.KnowledgeFolder(entityId)
                "source_link" -> return Destination.KnowledgeSource(entityId)
            }
        }
        if ((app == "kernel" || app == "contacts") && threadId == null) {
            // The contacts app names its own rows too (`contacts/contact/<id>`); approvals and
            // Read and sign are the kernel's only.
            when (type) {
                "approval_request" -> if (app == "kernel") return Destination.Approval(entityId)
                "contact" -> if (LINK_ID.matches(entityId)) return Destination.Contact(entityId)
                "company" -> if (LINK_ID.matches(entityId)) return Destination.Company(entityId)
                "client_action" -> if (app == "kernel" && LINK_ID.matches(entityId)) return Destination.ClientAction(entityId)
                "dashboard" -> if (app == "kernel" && LINK_ID.matches(entityId)) return Destination.Dashboard(entityId)
                "dashboard_table" -> if (app == "kernel" && LINK_ID.matches(entityId)) return Destination.DashboardTable(entityId)
            }
        }
        return Destination.AttentionEntity(app, type, entityId, threadId, messageId)
    }

    /** The entity id percent-decoded exactly once, when it is then identifier characters only. */
    private fun safeEntityId(segment: String): String? {
        val id = percentDecode(segment) ?: return null
        if (!SAFE_ENTITY_ID.matches(id) || id == "." || id.contains("..")) return null
        return id
    }

    // ---- liaison://connect -----------------------------------------------------------------

    private fun routeConnect(link: String, context: RouterContext): RouteResult {
        val query = link.substring(CONNECT_PREFIX.length)
        if (query.contains('#') || query.contains('&')) return RouteResult.Ignored
        val eq = query.indexOf('=')
        if (eq == -1 || query.substring(0, eq) != "server") return RouteResult.Ignored
        val value = percentDecode(query.substring(eq + 1).replace('+', ' ')) ?: return RouteResult.Ignored
        val target = parseServer(value, context.allowEmulatorHost) ?: return RouteResult.Ignored
        return RouteResult.ConfirmServerSwitch(target, target.isLiaisonCloud, target in context.signedInServers, then = null)
    }

    /** An explicit http(s) server address (a link never gets the typed-address leniency). */
    private fun parseServer(value: String, allowEmulatorHost: Boolean): ServerOrigin? {
        val lower = value.lowercase()
        if (!lower.startsWith("https://") && !lower.startsWith("http://")) return null
        val origin = ServerOrigin.parse(value, allowEmulatorHost) ?: return null
        val host = origin.host
        if (!host.contains('.') && !host.contains(':') && host != "localhost") return null
        return origin
    }

    // ---- https://<workspace>.liaison.sh ----------------------------------------------------

    private fun routeUniversal(link: String, context: RouterContext): RouteResult {
        val afterScheme = link.substring(HTTPS.length)
        val end = afterScheme.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it == -1) afterScheme.length else it }
        val host = afterScheme.substring(0, end).lowercase()
        if (!CLOUD_HOST.matches(host) || host.substringBefore('.') in RESERVED_CLOUD_LABELS) return RouteResult.Ignored
        val server = ServerOrigin.parse("https://$host") ?: return RouteResult.Ignored
        val destination = parseWebPath(afterScheme.substring(end)) ?: return RouteResult.Ignored
        if (server == context.currentServer) return open(server, destination)
        val then = open(server, destination)
        return RouteResult.ConfirmServerSwitch(server, isLiaisonCloud = true, known = server in context.signedInServers, then = then)
    }

    /** A web app path (as `apps/web` routes it) to the screen it shows, or null. */
    internal fun parseWebPath(rest: String): Destination? {
        if (rest.contains('#')) return null
        val queryAt = rest.indexOf('?')
        val path = (if (queryAt == -1) rest else rest.substring(0, queryAt)).ifEmpty { "/" }
        val query = if (queryAt == -1) "" else rest.substring(queryAt + 1)
        if (path == "/") {
            if (query.isEmpty()) return Destination.Home
            // `/?route=attention/...`: the web's notification route, one parameter, encoded once.
            if (!query.startsWith("route=") || query.contains('&')) return null
            val route = percentDecode(query.substring("route=".length)) ?: return null
            if (!route.startsWith("attention/")) return null
            return parseAttention(route.substring("attention/".length))
        }
        if (path == "/register") {
            // `/register?token=<token>`: an invitation, one parameter, the token as issued.
            if (!query.startsWith("token=") || query.contains('&')) return null
            val token = query.substring("token=".length)
            return if (InviteLink.TOKEN.matches(token)) Destination.Join(token) else null
        }
        APP_SETTINGS_PATH.matchEntire(path)?.let { m ->
            // `/settings/apps/<app>[?section=<id>]`: one parameter at most, both identifier-safe.
            val app = AppRenames.currentAppId(m.groupValues[1])
            if (query.isEmpty()) return Destination.AppSettings(app)
            if (!query.startsWith("section=") || query.contains('&')) return null
            val section = query.substring("section=".length)
            return if (SETTINGS_SECTION.matches(section)) Destination.AppSettings(app, section) else null
        }
        // Settings > Computers, Connected tools, Connectors, AI models, Agent behavior (T5.7).
        if (path.startsWith("/settings/")) parseConnectionSettings(path.substring("/settings/".length).split('/'), query)?.let { return it }
        DASHBOARD_PATH.matchEntire(path)?.let { m ->
            // `/dashboard/<id>[?range=&from=&to=&compare=]`: those four keys only (time-range.ts).
            val choice = sh.liaison.core.dashboards.DashboardTime.linkChoice(query) ?: return null
            val canonical = if (choice.isEmpty) null else buildList {
                choice.timeRange?.let { tr ->
                    add("range=${tr.preset.wire}")
                    tr.from?.let { add("from=$it") }
                    tr.to?.let { add("to=$it") }
                }
                choice.compare?.let { add("compare=${it.wire}") }
            }.joinToString("&")
            return Destination.Dashboard(m.groupValues[1], canonical)
        }
        if (query.isNotEmpty() || !path.startsWith("/")) return null
        val segments = path.substring(1).split('/')
        val first = segments.first()
        if (first == "settings" && segments.size > 1) return parseAdminSettings(segments.drop(1))
        if (first == "tickets") {
            return when {
                segments.size == 1 -> Destination.TicketsInbox
                segments.size == 2 && LINK_ID.matches(segments[1]) -> Destination.Ticket(segments[1])
                else -> null
            }
        }
        if (first == "projects") return parseProjects(segments.drop(1))
        if (first == "dashboards") return if (segments.size == 1) Destination.Dashboards else null
        if (first == "dashboard" || first == "dashboard-table") {
            if (segments.size != 2 || !LINK_ID.matches(segments[1])) return null
            return if (first == "dashboard") Destination.Dashboard(segments[1]) else Destination.DashboardTable(segments[1])
        }
        if (first == "agents") return parseAgents(segments.drop(1))
        if (first == "calendar") {
            return when {
                segments.size == 1 -> Destination.Calendar
                segments.size == 3 && segments[1] == "event" && EVENT_LINK_ID.matches(segments[2]) -> Destination.CalendarEvent(segments[2])
                else -> null
            }
        }
        if (first == "mail") {
            return when {
                segments.size == 1 -> Destination.Mail
                segments.size == 2 && LINK_ID.matches(segments[1]) -> Destination.MailConversation(segments[1])
                else -> null
            }
        }
        if (first == "knowledge") return parseKnowledge(segments.drop(1))
        if (first == "detail") return parseDetail(segments.drop(1))
        if (first == "sign") return if (segments.size == 2 && LINK_ID.matches(segments[1])) Destination.ClientAction(segments[1]) else null
        if (first == "contacts") return parseContacts(segments.drop(1))
        if (first in WEB_ROUTES) {
            return when {
                segments.size == 1 -> SINGLE_WEB_ROUTES[first]
                segments.size == 2 && LINK_ID.matches(segments[1]) ->
                    when (first) {
                        "threads" -> Destination.Thread(segments[1])
                        "sessions" -> Destination.Session(segments[1])
                        else -> null
                    }
                else -> null
            }
        }
        if (first in NOT_VIEWS || NOT_VIEW_PREFIXES.any { first.startsWith(it) } || segments.size > MAX_VIEW_SEGMENTS || path.length > MAX_VIEW_PATH) return null
        if (segments.any { !VIEW_SEGMENT.matches(it) || it == "." || it.contains("..") }) return null
        return Destination.AppView(path)
    }

    /**
     * `/knowledge`, `/knowledge/documents/<id>`, `/knowledge/folders/<id>`,
     * `/knowledge/sources/<id>`, `/knowledge/import`, `/knowledge/settings/synced-sources/add`
     * (the knowledge manifest's tab URLs).
     */
    private fun parseKnowledge(rest: List<String>): Destination? = when {
        rest.isEmpty() -> Destination.KnowledgeHome
        rest == listOf("import") -> Destination.KnowledgeImport
        rest == listOf("settings", "synced-sources", "add") -> Destination.KnowledgeSyncedSourceAdd
        rest.size == 2 && LINK_ID.matches(rest[1]) -> when (rest[0]) {
            "documents" -> Destination.KnowledgeDocument(rest[1])
            "folders" -> Destination.KnowledgeFolder(rest[1])
            "sources" -> Destination.KnowledgeSource(rest[1])
            else -> null
        }
        else -> null
    }

    /**
     * `/projects`, `/projects/<id>`, `/projects/capacity`, `/projects/tasks/<id>`,
     * `/projects/timesheet/<id>`, `/projects/reconcile/<id>`, `/projects/automations/<id>`
     * (the projects manifest's tab URLs).
     */
    private fun parseProjects(rest: List<String>): Destination? {
        if (rest.isEmpty()) return Destination.ProjectsHome
        if (rest.size == 1) {
            return when {
                rest[0] == "capacity" -> Destination.ProjectsCapacity
                LINK_ID.matches(rest[0]) && rest[0] !in PROJECTS_SECTIONS -> Destination.Project(rest[0])
                else -> null
            }
        }
        if (rest.size != 2 || !LINK_ID.matches(rest[1])) return null
        return when (rest[0]) {
            "tasks" -> Destination.Task(rest[1])
            "timesheet" -> Destination.ProjectTimesheet(rest[1])
            "reconcile" -> Destination.ProjectReconcile(rest[1])
            "automations" -> Destination.ProjectAutomations(rest[1])
            else -> null
        }
    }

    /**
     * The connections and AI settings links (web bootstrap settings hrefs): `computers[/<id>]`,
     * `nodes[/…]` (the old address: Computers, D15), `connected-tools`, `connectors` with at most
     * `?open=<app>`, `connectors/mcp/<id>`, `ai-models`, `ai/agent-behavior`. Anything else under
     * these words, or any other query, is refused (null); other settings paths fall through.
     */
    private fun parseConnectionSettings(parts: List<String>, query: String): Destination? {
        if (parts == listOf("connectors")) {
            if (query.isEmpty()) return Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.CONNECTORS.id)
            if (!query.startsWith("open=") || query.contains('&')) return null
            val app = query.substring("open=".length)
            return if (CONNECTOR_APP.matches(app)) Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.CONNECTORS.id, app) else null
        }
        // The old Nodes page and its `?node=&folder=` links land on Computers (web NodesRedirect).
        if (parts.firstOrNull() == "nodes" && parts.size <= 3) return Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.COMPUTERS.id)
        if (query.isNotEmpty()) return null
        return when {
            parts == listOf("computers") -> Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.COMPUTERS.id)
            parts.size == 2 && parts[0] == "computers" && LINK_ID.matches(parts[1]) -> Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.COMPUTERS.id, parts[1])
            parts == listOf("connected-tools") -> Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.CONNECTED_TOOLS.id)
            parts.size == 3 && parts[0] == "connectors" && parts[1] == "mcp" && LINK_ID.matches(parts[2]) ->
                Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.CONNECTORS.id, "mcp:${parts[2]}")
            parts == listOf("ai-models") -> Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.AI_MODELS.id)
            parts == listOf("ai", "agent-behavior") -> Destination.ConnectionSettings(sh.liaison.core.connections.ConnectionsSection.AGENT_BEHAVIOR.id)
            else -> null
        }
    }

    /** A connector app name in `?open=` (an app name as the manifests allow it). */
    private val CONNECTOR_APP = Regex("^[a-z][a-z0-9-]{0,63}$")

    /**
     * `/settings/admin/{users,roles,documents}[/<id>]`, `/settings/admin/org`, `/settings/usage`,
     * `/settings/system` (web bootstrap settings hrefs); any other settings path is refused.
     */
    private fun parseAdminSettings(rest: List<String>): Destination? {
        val inAdmin = rest[0] == "admin"
        val parts = if (inAdmin) rest.drop(1) else rest
        val section = parts.firstOrNull()?.let(sh.liaison.core.admin.AdminSection::ofId) ?: return null
        if (inAdmin != section.path.startsWith("/settings/admin/")) return null
        return when {
            parts.size == 1 -> Destination.AdminSettings(section.id)
            parts.size == 2 && section.takesId && LINK_ID.matches(parts[1]) -> Destination.AdminSettings(section.id, parts[1])
            else -> null
        }
    }

    /**
     * `/agents` (the person's own agent), `/agents/<handle>` and `/agents/<handle>/<tab>` (web
     * `agent-app.ts`): the handle with or without its `@`, identifier-safe; an unknown tab is
     * refused (fail closed).
     */
    private fun parseAgents(rest: List<String>): Destination? {
        if (rest.isEmpty() || (rest.size == 1 && rest[0].isEmpty())) return Destination.Agent()
        if (rest.size > 2) return null
        val handle = rest[0].removePrefix("@")
        if (!LINK_ID.matches(handle)) return null
        if (rest.size == 1) return Destination.Agent(handle)
        return if (rest[1] in AGENT_TABS) Destination.Agent(handle, rest[1]) else null
    }

    private val AGENT_TABS = setOf("skills", "routines", "memory", "knowledge", "activity", "settings")

    /** `/contacts`, `/contacts/<id>`, `/contacts/companies`, `/contacts/companies/<id>` (the contacts manifest). */
    private fun parseContacts(rest: List<String>): Destination? =
        when {
            rest.isEmpty() -> Destination.ContactsList
            rest.size == 1 && rest[0] == "companies" -> Destination.CompaniesList
            rest.size == 1 && LINK_ID.matches(rest[0]) -> Destination.Contact(rest[0])
            rest.size == 2 && rest[0] == "companies" && LINK_ID.matches(rest[1]) -> Destination.Company(rest[1])
            else -> null
        }

    /**
     * `/detail/<app>/<entity>/<id>` (web DetailTab): three non-empty segments; the id is
     * decoded once, a refund's literal `:` (an encoded GID never has one) splits
     * `<orderId>:<id>`, each half decoded. A decoded id keeps to identifier characters plus
     * `/` inside (a GID), never `..` nor a leading or trailing `/`; an in-tree app's id has
     * no `/` at all (its rows are plain ids). Anything else is refused (fail closed).
     */
    private fun parseDetail(rest: List<String>): Destination? {
        if (rest.size != 3 || rest.any { it.isEmpty() }) return null
        val (named, entity, raw) = rest
        if (!DETAIL_NAME.matches(named) || !DETAIL_ENTITY.matches(entity) || raw.length > MAX_DETAIL_ID) return null
        val app = AppRenames.currentAppId(named)
        val colon = raw.indexOf(':')
        val (orderId, id) =
            if (entity == "refund" && colon != -1) {
                val order = percentDecode(raw.substring(0, colon)) ?: return null
                order to (percentDecode(raw.substring(colon + 1)) ?: return null)
            } else {
                null to (percentDecode(raw) ?: return null)
            }
        if (!detailId(id) || (orderId != null && !detailId(orderId))) return null
        if (app in IN_TREE_APPS && (!SAFE_ENTITY_ID.matches(id) || orderId != null)) return null
        return Destination.Detail(app, entity, id, orderId)
    }

    private fun detailId(id: String): Boolean =
        DETAIL_ID.matches(id) && !id.contains("..") && !id.startsWith("/") && !id.endsWith("/")

    // ---- shared ----------------------------------------------------------------------------

    private fun open(server: ServerOrigin?, destination: Destination, switchesServer: Boolean = false): RouteResult.Open =
        RouteResult.Open(server, destination, backStackFor(destination), switchesServer)

    /**
     * `decodeURIComponent`: every `%XX` to its byte, the result strict UTF-8; null on a
     * malformed escape or invalid UTF-8.
     */
    internal fun percentDecode(text: String): String? {
        if ('%' !in text) return text
        val out = ArrayList<Byte>(text.length)
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (c == '%') {
                val hi = text.getOrNull(i + 1)?.digitToIntOrNull(16) ?: return null
                val lo = text.getOrNull(i + 2)?.digitToIntOrNull(16) ?: return null
                out.add(((hi shl 4) or lo).toByte())
                i += 3
            } else {
                c.toString().encodeToByteArray().forEach { out.add(it) }
                i++
            }
        }
        return try {
            out.toByteArray().decodeToString(throwOnInvalidSequence = true)
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private const val SCHEME = "liaison://"
    private const val HTTPS = "https://"
    private const val CONNECT_PREFIX = "liaison://connect?"
    private const val ATTENTION_PREFIX = "liaison://attention/"

    /** An id: what the API's own uuids and short ids are made of. */
    private val LINK_ID = Regex("^[A-Za-z0-9_-]{1,64}$")

    /** `/dashboard/<id>`: the one path that may carry a query (its range). */
    private val DASHBOARD_PATH = Regex("^/dashboard/([A-Za-z0-9_-]{1,64})$")

    /** `/settings/apps/<app>`: an app name as the manifests allow it. */
    private val APP_SETTINGS_PATH = Regex("^/settings/apps/([a-z][a-z0-9-]{0,63})$")

    /** A settings section id (kebab-case, app-sdk SECTION_ID_REGEX). */
    private val SETTINGS_SECTION = Regex("^[a-z][a-z0-9-]{0,63}$")

    /** `/projects/<section>` words that are not a project id. */
    private val PROJECTS_SECTIONS: Set<String> = setOf("tasks", "timesheet", "reconcile", "automations", "capacity")

    /** An event link's id: an event id, optionally `~` and an occurrence key (`20261116T080000Z`, `20261116`). */
    private val EVENT_LINK_ID = Regex("^[A-Za-z0-9_-]{1,128}(~[0-9]{8}(T[0-9]{6}Z)?)?$")
    private val ATTENTION_PATH = Regex("^([a-z][a-z0-9_-]{0,63})/([A-Za-z][A-Za-z0-9_-]{0,63})/([A-Za-z0-9_.:@~+=,%-]{1,384})$")
    private val SAFE_ENTITY_ID = Regex("^[A-Za-z0-9_.:@~+=,-]{1,128}$")
    private val FOCUS_QUERY = Regex("^\\?thread=([^&#]*)&message=([^&#]*)$")

    private val ID_ROUTES: List<Pair<String, (String) -> Destination>> =
        listOf(
            "liaison://thread/" to { id -> Destination.Thread(id) },
            "liaison://session/" to { id -> Destination.Session(id) },
        )

    /** One DNS label under liaison.sh: a Cloud workspace host. */
    private val CLOUD_HOST = Regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.liaison\\.sh$")

    /** liaison.sh hosts that are not workspaces (the site and its preview). */
    private val RESERVED_CLOUD_LABELS = setOf("www", "preview")

    private val SINGLE_WEB_ROUTES: Map<String, Destination> =
        mapOf(
            "chats" to Destination.ThreadsList,
            "sessions" to Destination.SessionsList,
            "approvals" to Destination.ApprovalsList,
            "work" to Destination.Work,
            "settings" to Destination.Settings,
            "search" to Destination.Search,
            "help" to Destination.Help,
        )

    /** First segments the native app has its own screen for: an unknown shape under them is refused. */
    private val WEB_ROUTES: Set<String> = SINGLE_WEB_ROUTES.keys + "threads"

    /** Server paths that are not views of the web app (the app link files' exclusions). */
    private val NOT_VIEWS = setOf("api", "auth", "oauth", ".well-known", "assets", "register", "")

    /** First segments excluded by prefix (`/ws*`, `/login*`, `/signup*`, `/pay*`). */
    private val NOT_VIEW_PREFIXES = listOf("ws", "login", "signup", "pay")


    /** An app name in a detail link (manifest names). */
    private val DETAIL_NAME = Regex("^[a-z][a-z0-9_-]{0,63}$")

    /** An entity name in a detail link: manifests name entities in camelCase too (`draftOrder`). */
    private val DETAIL_ENTITY = Regex("^[A-Za-z][A-Za-z0-9_-]{0,63}$")
    private const val MAX_DETAIL_ID = 384

    /** A detail link's decoded id: identifier characters, plus `/` inside (a GID). */
    private val DETAIL_ID = Regex("^[A-Za-z0-9_.:@~+=,/-]{1,384}$")

    /** The apps built into the server (`apps/api/src/apps`): their entities are never an add-on's. */
    private val IN_TREE_APPS = setOf("kernel", "calendar", "contacts", "knowledge", "mail", "mcp-manager", "projects", "tickets")

    private val VIEW_SEGMENT = Regex("^[A-Za-z0-9_.:@~+=,-]{1,128}$")
    private const val MAX_VIEW_SEGMENTS = 8
    private const val MAX_VIEW_PATH = 512
}

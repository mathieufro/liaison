// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.contacts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.GetCompanyActivityDataItemsItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.ToastHost
import sh.liaison.mobile.shell.displayTime
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import java.text.Collator
import java.text.Normalizer
import java.util.Locale

/** Test ids of the contacts, companies, Read and sign and detail screens (parity `testId`s). */
object ContactsTags {
    const val LIST = "contacts.screen"
    const val SEARCH = "contacts.search"
    const val FILTER_PEOPLE = "contacts.filter.people"
    const val FILTER_ALL = "contacts.filter.all"
    const val GROUP_FILTER = "contacts.filter.group"
    const val GROUP_CLEAR = "contacts.filter.group.clear"
    const val GROUPS = "contacts.groups"
    /** The Companies segment of the People / Companies scope. */
    const val COMPANIES_ENTRY = "contacts.companies"
    const val SCOPE_PEOPLE = "contacts.scope.people"
    fun section(key: String) = "contacts.section.$key"
    const val COUNT = "contacts.count"
    const val EMPTY = "contacts.empty"
    const val FAILED = "contacts.failed"
    const val LOADING = "contacts.loading"
    const val MORE = "contacts.more"
    const val SEARCH_ALL = "contacts.searchAll"
    const val SELECTION = "contacts.selection"
    const val SELECTION_ADD = "contacts.selection.add"
    const val SELECTION_CLEAR = "contacts.selection.clear"
    const val GROUP_SHEET = "contacts.groupSheet"
    const val NEW_GROUP = "contacts.groupSheet.new"
    const val NEW_GROUP_NAME = "contacts.groupSheet.name"
    const val NEW_GROUP_CREATE = "contacts.groupSheet.create"
    fun row(id: String) = "contacts.row.$id"
    fun email(id: String) = "contacts.row.$id.email"
    fun call(id: String) = "contacts.row.$id.call"
    fun group(id: String) = "contacts.groupSheet.$id"

    const val DETAIL = "contact.screen"
    const val DETAIL_NOT_FOUND = "contact.notFound"
    const val DETAIL_FAILED = "contact.failed"
    const val DETAIL_MENU = "contact.menu"
    const val EDIT = "contact.edit"
    const val EDIT_NAME = "contact.edit.name"
    const val EDIT_PHONE = "contact.edit.phone"
    const val EDIT_COMPANY = "contact.edit.company"
    const val EDIT_SAVE = "contact.edit.save"
    const val BASIS = "contact.basis"
    const val ADDRESSES = "contact.addresses"
    const val ADDRESSES_READ_ONLY = "contact.addresses.readOnly"
    const val ACTIVITY = "contact.activity"
    const val ACTIVITY_OLDER = "contact.activity.older"
    const val DISCUSSION = "contact.discussion"
    const val ADD_TO_GROUP = "contact.menu.addToGroup"
    const val SHARE = "contact.menu.share"
    const val MERGE = "contact.menu.merge"
    const val TRUST = "contact.menu.trust"
    const val TRUST_DOMAIN = "contact.menu.trustDomain"
    const val UNTRUST = "contact.menu.untrust"
    const val DELETE = "contact.menu.delete"
    const val DELETE_CONFIRM = "contact.delete.confirm"
    const val MERGE_SCREEN = "contact.merge"
    const val MERGE_SEARCH = "contact.merge.search"
    const val MERGE_CONFIRM = "contact.merge.confirm"
    fun mergeCandidate(id: String) = "contact.merge.candidate.$id"
    fun address(id: String) = "contact.address.$id"
    fun addressVerify(id: String) = "contact.address.$id.verify"
    fun addressStale(id: String) = "contact.address.$id.stale"
    fun addressArchive(id: String) = "contact.address.$id.archive"
    const val VERIFY_SHEET = "contact.address.verifySheet"
    const val VERIFY_SUBMIT = "contact.address.verifySheet.submit"

    const val COMPANIES = "companies.screen"
    const val COMPANIES_SEARCH = "companies.search"
    const val COMPANIES_NEW = "companies.new"
    const val COMPANIES_EMPTY = "companies.empty"
    const val COMPANIES_FAILED = "companies.failed"
    const val COMPANIES_COUNT = "companies.count"
    fun companyRow(id: String) = "companies.row.$id"
    const val NEW_COMPANY = "company.new"
    const val NEW_COMPANY_NAME = "company.new.name"
    const val NEW_COMPANY_DOMAIN = "company.new.domain"
    const val NEW_COMPANY_SAVE = "company.new.save"

    const val COMPANY = "company.screen"
    const val COMPANY_NO_ACCESS = "company.noAccess"
    const val COMPANY_FAILED = "company.failed"
    const val COMPANY_MENU = "company.menu"
    const val COMPANY_DELETE = "company.menu.delete"
    const val COMPANY_DELETE_CONFIRM = "company.delete.confirm"
    const val COMPANY_SHARE = "company.menu.share"
    const val COMPANY_MERGE = "company.menu.merge"
    const val COMPANY_DUPLICATE = "company.duplicate"
    const val COMPANY_DUPLICATE_MERGE = "company.duplicate.merge"
    const val COMPANY_DUPLICATE_KEEP = "company.duplicate.keep"
    const val COMPANY_MERGE_HOLDING = "company.duplicate.holding"
    const val COMPANY_MERGE_UNDO = "company.duplicate.undo"
    const val COMPANY_KEPT = "company.duplicate.kept"
    const val COMPANY_KEPT_UNDO = "company.duplicate.kept.undo"
    const val MERGE_COMPANY = "company.merge.screen"
    const val MERGE_COMPANY_SEARCH = "company.merge.search"
    fun mergeCompanyHit(id: String) = "company.merge.hit.$id"
    const val MERGE_COMPANY_CONFIRM = "company.merge.confirm"
    const val COMPANY_TAB_OVERVIEW = "company.tab.overview"
    const val COMPANY_TAB_TIMELINE = "company.tab.timeline"
    const val COMPANY_TAB_DISCUSSION = "company.tab.discussion"
    const val COMPANY_ADD_PERSON = "company.addPerson"
    const val COMPANY_PORTAL = "company.portal"
    const val COMPANY_PORTAL_INVITE = "company.portal.invite"
    const val COMPANY_PORTAL_SIGN_IN = "company.portal.signIn"
    const val COMPANY_PORTAL_END = "company.portal.end"
    const val COMPANY_PORTAL_END_CONFIRM = "company.portal.end.confirm"
    const val COMPANY_PORTAL_RESTORE = "company.portal.restore"
    const val COMPANY_PORTAL_LOG = "company.portal.log"
    fun portalPerson(id: String) = "company.portal.person.$id"
    fun portalEnd(id: String) = "company.portal.person.$id.end"
    fun portalResetTotp(id: String) = "company.portal.person.$id.resetTotp"
    const val PORTAL_END_CONFIRM = "company.portal.end.confirm"
    const val PORTAL_INVITE_SHEET = "company.portal.inviteSheet"
    const val PORTAL_INVITE_SEND = "company.portal.inviteSheet.send"
    const val PORTAL_INVITE_NAME = "company.portal.inviteSheet.name"
    const val PORTAL_INVITE_EMAIL = "company.portal.inviteSheet.email"

    const val SIGN = "sign.screen"
    const val DETAIL_TARGET = "detail.screen"
}

/** A pushed screen of the contacts area: back, title, actions, the offline line, a toast host. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContactsPage(
    title: String,
    offline: Boolean,
    testTag: String,
    /** Back to the list; null when the list shows beside the page (wide windows). */
    onBack: (() -> Unit)?,
    toasts: SnackbarHostState? = null,
    actions: @Composable () -> Unit = {},
    content: @Composable () -> Unit,
) {
    Scaffold(
        modifier = Modifier.testTag(testTag),
        topBar = {
            TopAppBar(
                title = { Text(title) },
                navigationIcon = {
                    if (onBack != null) {
                        IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    }
                },
                actions = { actions() },
            )
        },
        snackbarHost = { if (toasts != null) ToastHost(toasts) },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            content()
        }
    }
}

/** What the Contacts screen lists: people, or companies (a segmented scope at its top). */
enum class ContactsScope { People, Companies }

/** People / Companies, under the search field (Apple's scope bar). */
@Composable
fun ContactsScopeBar(scope: ContactsScope, onScope: (ContactsScope) -> Unit, modifier: Modifier = Modifier) {
    val options = ContactsScope.entries
    SingleChoiceSegmentedButtonRow(modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
        options.forEachIndexed { i, option ->
            val people = option == ContactsScope.People
            SegmentedButton(
                selected = scope == option,
                onClick = { if (scope != option) onScope(option) },
                shape = SegmentedButtonDefaults.itemShape(i, options.size),
                // No check mark: the two words need the room at large font sizes.
                icon = {},
                modifier = Modifier.testTag(if (people) ContactsTags.SCOPE_PEOPLE else ContactsTags.COMPANIES_ENTRY),
            ) {
                Text(stringResource(if (people) R.string.contacts_modePeople else R.string.contacts_companies_title))
            }
        }
    }
}

/** One A-Z section of a list (Apple Contacts): its letter and its rows. */
data class ContactsSection<T>(val key: String, val rows: List<T>)

/**
 * A-Z sections: rows sorted by name, one section per first letter, "#" last for names that
 * start with no letter. Accents fold onto their letter ("Émile" is under E).
 */
object ContactsIndex {
    const val OTHER = "#"
    private val marks = Regex("\\p{Mn}+")

    fun key(name: String): String {
        val first = name.trim().firstOrNull()?.takeIf { it.isLetter() } ?: return OTHER
        val folded = Normalizer.normalize(first.toString(), Normalizer.Form.NFD).replace(marks, "")
        return folded.uppercase(Locale.ROOT).ifEmpty { OTHER }
    }

    fun <T> sections(rows: List<T>, name: (T) -> String): List<ContactsSection<T>> {
        val collator = Collator.getInstance().apply { strength = Collator.SECONDARY }
        val sorted = rows.sortedWith { a, b -> collator.compare(name(a), name(b)) }
        val letters = LinkedHashMap<String, MutableList<T>>()
        val rest = mutableListOf<T>()
        for (row in sorted) {
            val key = key(name(row))
            if (key == OTHER) rest += row else letters.getOrPut(key) { mutableListOf() } += row
        }
        val out = letters.map { (key, list) -> ContactsSection(key, list.toList()) }
        return if (rest.isEmpty()) out else out + ContactsSection(OTHER, rest.toList())
    }
}

/** The row's one secondary line: the company, unless the contact is that company. */
fun companyLine(name: String, company: String?): String? {
    val c = company?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val collator = Collator.getInstance().apply { strength = Collator.PRIMARY }
    return if (collator.compare(c, name.trim()) == 0) null else c
}

/** A letter heading over its section, pinned while the section scrolls. */
@Composable
fun SectionLetter(key: String) {
    Text(
        key,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .semantics { heading() }
            .testTag(ContactsTags.section(key)),
    )
}

/** A section title inside a detail screen (a heading for TalkBack). */
@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 4.dp).semantics { heading() },
    )
}

/** A quiet line of supporting text inside a section. */
@Composable
fun QuietLine(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
    )
}

/** The activity timeline rows (contact or company), "Show older activity", and the apps that did not answer. */
fun LazyListScope.activityRows(
    state: ActivityState,
    emptyText: @Composable () -> String,
    onOlder: () -> Unit,
    onRetry: () -> Unit,
    olderTag: String,
) {
    item(key = "activity.head") { SectionTitle(stringResource(R.string.contacts_eyebrowActivity)) }
    state.unavailable.forEach { u ->
        item(key = "activity.unavailable.${u.source}") { QuietLine(stringResource(R.string.contacts_activity_unavailable, u.label)) }
    }
    val items = state.items
    when {
        items == null && state.failed -> item(key = "activity.failed") {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(stringResource(R.string.contacts_activity_error), style = MaterialTheme.typography.bodyMedium)
                TextButton(onClick = onRetry) { Text(stringResource(R.string.contacts_activity_retry)) }
            }
        }
        items == null -> item(key = "activity.loading") { QuietLine(stringResource(R.string.contacts_activity_reading)) }
        items.isEmpty() -> item(key = "activity.empty") { QuietLine(emptyText()) }
        else -> {
            items.forEach { a -> item(key = "activity.${a.id}") { ActivityRow(a) } }
            if (state.nextBefore != null) {
                item(key = "activity.older") {
                    TextButton(onClick = onOlder, enabled = !state.loadingOlder, modifier = Modifier.padding(horizontal = 8.dp).testTag(olderTag)) {
                        Text(stringResource(R.string.contacts_activity_showOlder))
                    }
                }
            }
        }
    }
}

@Composable
private fun ActivityRow(a: GetCompanyActivityDataItemsItem) {
    ListRow(
        title = a.title,
        overline = sourceLabel(a.source),
        supporting = a.who,
        meta = displayTime(a.at),
        testTag = "activity.row.${a.id}",
    )
}

@Composable
private fun sourceLabel(source: String): String =
    when (source) {
        "mail" -> stringResource(R.string.contacts_activity_sources_mail)
        "tickets" -> stringResource(R.string.contacts_activity_sources_tickets)
        "invoicing" -> stringResource(R.string.contacts_activity_sources_invoicing)
        "calendar" -> stringResource(R.string.contacts_activity_sources_calendar)
        "projects" -> stringResource(R.string.contacts_activity_sources_projects)
        else -> stringResource(R.string.contacts_activity_sources_company)
    }

// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.contacts

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import sh.liaison.core.contract.ListContactGroupMembersDataItem
import sh.liaison.core.contract.ListContactsDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.ui.AppIcons

/** Edit the identity fields (a pushed screen, never a popup): name, phone, company. */
@Composable
fun EditContactScreen(contact: ListContactGroupMembersDataItem, offline: Boolean, busy: Boolean, onBack: () -> Unit, onSave: (String?, String?, String?) -> Unit) {
    var name by rememberSaveable { mutableStateOf(contact.name.orEmpty()) }
    var phone by rememberSaveable { mutableStateOf(contact.phone.orEmpty()) }
    var company by rememberSaveable { mutableStateOf(contact.company.orEmpty()) }
    ContactsPage(contactName(contact.name, contact.email), offline, ContactsTags.EDIT, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            OutlinedTextField(name, { name = it.take(200) }, label = { Text(stringResource(R.string.contacts_fieldName)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(ContactsTags.EDIT_NAME))
            OutlinedTextField(phone, { phone = it.take(64) }, label = { Text(stringResource(R.string.contacts_fieldPhone)) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag(ContactsTags.EDIT_PHONE))
            OutlinedTextField(company, { company = it.take(200) }, label = { Text(stringResource(R.string.contacts_fieldCompany)) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag(ContactsTags.EDIT_COMPANY))
            PrimaryButton(
                stringResource(R.string.contacts_save),
                onClick = { onSave(name, phone, company) },
                enabled = !busy,
                modifier = Modifier.padding(top = 16.dp),
                testTag = ContactsTags.EDIT_SAVE,
            )
        }
    }
}

/**
 * Merge with... (a pushed screen): pick the duplicate, compare the fields side by side,
 * then "Confirm Merge"; this contact absorbs the other one.
 */
@Composable
fun MergeContactScreen(
    target: ListContactGroupMembersDataItem,
    offline: Boolean,
    busy: Boolean,
    search: suspend (String) -> List<ListContactsDataItem>,
    load: suspend (String) -> ListContactGroupMembersDataItem?,
    onBack: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var candidates by remember { mutableStateOf<List<ListContactsDataItem>>(emptyList()) }
    var source by remember { mutableStateOf<ListContactGroupMembersDataItem?>(null) }
    LaunchedEffect(query) {
        delay(ContactsModel.SEARCH_DEBOUNCE_MS)
        candidates = search(query)
    }
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(picked) { source = picked?.let { load(it) } }
    ContactsPage(stringResource(R.string.contacts_mergeContacts), offline, ContactsTags.MERGE_SCREEN, onBack) {
        val s = source
        if (s == null) {
            QuietLine(stringResource(R.string.contacts_mergeDescription))
            OutlinedTextField(
                query,
                { query = it.take(200) },
                placeholder = { Text(stringResource(R.string.contacts_searchContacts)) },
                leadingIcon = { Icon(AppIcons.Search, contentDescription = null) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ContactsTags.MERGE_SEARCH),
            )
            LazyColumn(Modifier.fillMaxSize()) {
                items(candidates, key = { it.id }) { c ->
                    val n = contactName(c.name, c.email)
                    ListRow(title = n, supporting = c.email, leading = { Avatar(n, seed = c.id) }, onClick = { picked = c.id }, testTag = ContactsTags.mergeCandidate(c.id))
                }
            }
        } else {
            val targetName = contactName(target.name, target.email)
            val sourceName = contactName(s.name, s.email)
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                SectionTitle(stringResource(R.string.contacts_targetContact))
                CompareRow(stringResource(R.string.contacts_fieldName), target.name, s.name)
                CompareRow(stringResource(R.string.contacts_fieldEmail), target.email, s.email)
                CompareRow(stringResource(R.string.contacts_fieldPhone), target.phone, s.phone)
                CompareRow(stringResource(R.string.contacts_fieldCompany), target.company, s.company)
                QuietLine(stringResource(R.string.contacts_mergeAbsorbs, targetName, sourceName))
                s.email?.takeIf { it != target.email }?.let { QuietLine(stringResource(R.string.contacts_willBeDiscarded, it)) }
                QuietLine(stringResource(R.string.contacts_mergeFootnote))
                PrimaryButton(
                    stringResource(R.string.contacts_confirmMerge),
                    onClick = { onConfirm(s.id) },
                    enabled = !busy && !offline,
                    modifier = Modifier.padding(16.dp),
                    testTag = ContactsTags.MERGE_CONFIRM,
                )
            }
        }
    }
}

/** One field of the merge compare: what the survivor keeps, and what the other one had. */
@Composable
private fun CompareRow(label: String, kept: String?, other: String?) {
    val empty = stringResource(R.string.contacts_empty)
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
        Text(label, style = MaterialTheme.typography.labelLarge)
        androidx.compose.foundation.layout.Row(horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.contacts_survivor), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(kept ?: empty, style = MaterialTheme.typography.bodyMedium)
        }
        androidx.compose.foundation.layout.Row(horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.contacts_duplicate), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(other ?: empty, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

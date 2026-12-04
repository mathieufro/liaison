// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.contacts

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import sh.liaison.core.contract.GetContactSharingData
import sh.liaison.core.contract.ListApprovalsDataItemSendGuardRecipientsItemBasis
import sh.liaison.core.contract.ListCompaniesDataItemOrgAccess
import sh.liaison.core.contract.ListContactAddressesDataItem
import sh.liaison.core.contract.ListContactAddressesDataItemRole
import sh.liaison.core.contract.ListContactAddressesDataItemSource
import sh.liaison.core.contract.ListContactGroupMembersDataItem
import sh.liaison.core.contract.ListTrustedSendersDataItem
import sh.liaison.core.contract.ListTrustedSendersDataItemKind
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.shell.displayTime
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.P3Icons

data class ContactDetailActions(
    val onBack: (() -> Unit)? = {},
    val onRetry: () -> Unit = {},
    val onEdit: () -> Unit = {},
    val onMerge: () -> Unit = {},
    val onDiscussion: () -> Unit = {},
    val onOpenCompany: (String) -> Unit = {},
    val onOlderActivity: () -> Unit = {},
    val onRetryActivity: () -> Unit = {},
    val onVerify: (String, ListContactAddressesDataItemSource, String?) -> Unit = { _, _, _ -> },
    val onStale: (String, Boolean) -> Unit = { _, _ -> },
    val onArchive: (String) -> Unit = {},
    val onAddToGroup: () -> Unit = {},
    val onShare: () -> Unit = {},
    val onTrust: (Boolean) -> Unit = {},
    val onUntrust: (ListTrustedSendersDataItem) -> Unit = {},
    val onDelete: () -> Unit = {},
)

/** The trusted-sender entry that covers [email] (its address, else its domain), if any. */
fun trustFor(email: String?, trusted: List<ListTrustedSendersDataItem>): ListTrustedSendersDataItem? {
    val e = email?.lowercase() ?: return null
    return trusted.firstOrNull { it.kind == ListTrustedSendersDataItemKind.ADDRESS && it.value.lowercase() == e }
        ?: trusted.firstOrNull { it.kind == ListTrustedSendersDataItemKind.DOMAIN && it.value.lowercase() == e.substringAfter('@') }
}

/**
 * One contact (charter app-tab:contacts:contact-detail): identity with tap to edit (a pushed
 * screen), the follow-ups basis, addresses (verify, stale, archive; read only without edit
 * rights), groups, the discussion (the P3 thread), the activity timeline, and More: add to
 * group, share, merge (pushed compare and confirm), trusted sender, delete behind a confirm.
 */
@Composable
fun ContactDetailScreen(
    state: ContactDetailState,
    offline: Boolean,
    canWrite: Boolean,
    actions: ContactDetailActions,
    toasts: SnackbarHostState? = null,
) {
    val c = state.contact
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val trust = trustFor(c?.email, state.trusted)
    ContactsPage(
        title = c?.let { contactName(it.name, it.email) } ?: stringResource(R.string.contacts_contactFallback),
        offline = offline,
        testTag = ContactsTags.DETAIL,
        onBack = actions.onBack,
        toasts = toasts,
        actions = {
            if (c != null) {
                IconButton(onClick = { menu = true }, modifier = Modifier.testTag(ContactsTags.DETAIL_MENU)) {
                    Icon(P3Icons.More, contentDescription = stringResource(R.string.contacts_moreActions))
                }
                LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text(stringResource(R.string.contacts_groups_addToGroup)) }, onClick = { menu = false; actions.onAddToGroup() }, modifier = Modifier.testTag(ContactsTags.ADD_TO_GROUP))
                    DropdownMenuItem(text = { Text(stringResource(R.string.contacts_sharing_share)) }, onClick = { menu = false; actions.onShare() }, modifier = Modifier.testTag(ContactsTags.SHARE))
                    if (canWrite) DropdownMenuItem(text = { Text(stringResource(R.string.contacts_mergeWith)) }, onClick = { menu = false; actions.onMerge() }, modifier = Modifier.testTag(ContactsTags.MERGE))
                    val email = c.email
                    if (email != null && trust == null) {
                        DropdownMenuItem(text = { Text(stringResource(R.string.contacts_trusted_trust)) }, onClick = { menu = false; actions.onTrust(false) }, modifier = Modifier.testTag(ContactsTags.TRUST))
                        DropdownMenuItem(text = { Text(stringResource(R.string.contacts_trusted_trustDomain, email.substringAfter('@'))) }, onClick = { menu = false; actions.onTrust(true) }, modifier = Modifier.testTag(ContactsTags.TRUST_DOMAIN))
                    } else if (trust != null) {
                        DropdownMenuItem(text = { Text(stringResource(R.string.contacts_trusted_untrust)) }, onClick = { menu = false; actions.onUntrust(trust) }, modifier = Modifier.testTag(ContactsTags.UNTRUST))
                    }
                    if (canWrite) DropdownMenuItem(text = { Text(stringResource(R.string.contacts_deleteContact)) }, onClick = { menu = false; confirmDelete = true }, modifier = Modifier.testTag(ContactsTags.DELETE))
                }
            }
        },
    ) {
        when {
            state.notFound -> EmptyState(title = stringResource(R.string.contacts_contactNotFound), testTag = ContactsTags.DETAIL_NOT_FOUND)
            c == null && state.failed -> ErrorState(title = stringResource(R.string.native_shell_loadFailed), onRetry = actions.onRetry, testTag = ContactsTags.DETAIL_FAILED)
            c == null -> QuietLine(stringResource(R.string.contacts_activity_reading))
            else -> ContactBody(c, state, canWrite, trust, actions)
        }
    }
    if (confirmDelete) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(stringResource(R.string.contacts_deleteThisContactPermanently)) },
            confirmButton = {
                TextButton(onClick = { confirmDelete = false; actions.onDelete() }, modifier = Modifier.testTag(ContactsTags.DELETE_CONFIRM)) {
                    Text(stringResource(R.string.contacts_deleteContact))
                }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.contacts_cancel)) } },
        )
    }
}

@Composable
private fun ContactBody(c: ListContactGroupMembersDataItem, state: ContactDetailState, canWrite: Boolean, trust: ListTrustedSendersDataItem?, actions: ContactDetailActions) {
    val context = LocalContext.current
    val name = contactName(c.name, c.email)
    var verifying by remember { mutableStateOf<ListContactAddressesDataItem?>(null) }
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "head") {
            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Avatar(name, size = 56.dp)
                Column(Modifier.weight(1f)) {
                    Text(name, style = MaterialTheme.typography.titleLarge)
                    val added = stringResource(R.string.contacts_addedWhen, displayTime(c.createdAt))
                    val edited = if (c.updatedAt != c.createdAt) stringResource(R.string.contacts_editedWhen, displayTime(c.updatedAt)) else null
                    Text(listOfNotNull(added, edited).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            FlowRow(Modifier.padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                c.email?.takeIf { it.isNotBlank() }?.let { e ->
                    TextButton(onClick = { context.startActivity(Intent(Intent.ACTION_SENDTO, "mailto:$e".toUri())) }, modifier = Modifier.testTag("contact.email")) { Text(stringResource(R.string.contacts_fieldEmail)) }
                }
                c.phone?.takeIf { it.isNotBlank() }?.let { p ->
                    TextButton(onClick = { context.startActivity(Intent(Intent.ACTION_DIAL, "tel:${p.filter { ch -> ch.isDigit() || ch == '+' }}".toUri())) }, modifier = Modifier.testTag("contact.call")) { Text(stringResource(R.string.contacts_fieldPhone)) }
                }
            }
        }
        item(key = "addonSlots") { sh.liaison.mobile.apphost.AddOnSlotCards("contact_detail", c.id) }
        item(key = "identity") {
            SectionTitle(stringResource(R.string.contacts_eyebrowIdentity))
            val edit = if (canWrite) actions.onEdit else null
            ListRow(title = c.name ?: stringResource(R.string.contacts_addAName), overline = stringResource(R.string.contacts_fieldName), onClick = edit, testTag = "${ContactsTags.EDIT}.name")
            c.email?.let { ListRow(title = it, overline = stringResource(R.string.contacts_fieldEmail), testTag = "${ContactsTags.EDIT}.email") }
            ListRow(title = c.phone ?: stringResource(R.string.contacts_addAPhone), overline = stringResource(R.string.contacts_fieldPhone), onClick = edit, testTag = "${ContactsTags.EDIT}.phone")
            val companyId = c.companyId
            ListRow(
                title = c.company ?: stringResource(R.string.contacts_addACompany),
                overline = stringResource(R.string.contacts_fieldCompany),
                onClick = if (companyId != null) ({ actions.onOpenCompany(companyId) }) else edit,
                testTag = "${ContactsTags.EDIT}.company",
            )
            if (trust != null) {
                QuietLine(
                    if (trust.kind == ListTrustedSendersDataItemKind.DOMAIN) stringResource(R.string.contacts_trusted_byDomain, trust.value) else stringResource(R.string.contacts_trusted_byAddress),
                )
            }
        }
        item(key = "basis") {
            SectionTitle(stringResource(R.string.contacts_followUps_label))
            QuietLine(basisLine(c.lawfulBasis), Modifier.testTag(ContactsTags.BASIS))
        }
        item(key = "addresses.head") { SectionTitle(stringResource(R.string.contacts_addresses_eyebrow)) }
        val addresses = state.addresses
        if (addresses != null) {
            if (addresses.isEmpty()) item(key = "addresses.empty") { QuietLine(stringResource(R.string.contacts_addresses_empty)) }
            if (!state.canEditAddresses && addresses.isNotEmpty()) {
                item(key = "addresses.readOnly") { QuietLine(stringResource(R.string.contacts_addresses_readOnly), Modifier.testTag(ContactsTags.ADDRESSES_READ_ONLY)) }
            }
            addresses.forEach { a ->
                item(key = "address.${a.id}") {
                    AddressCard(a, state.canEditAddresses, onVerify = { verifying = a }, onStale = { actions.onStale(a.id, a.staleAt == null) }, onArchive = { actions.onArchive(a.id) })
                }
            }
        }
        if (state.groups.isNotEmpty()) {
            item(key = "groups") {
                SectionTitle(stringResource(R.string.contacts_groups_title))
                state.groups.forEach { g -> QuietLine(stringResource(R.string.contacts_groups_inGroup, g.name)) }
            }
        }
        item(key = "discussion") {
            SectionTitle(stringResource(R.string.contacts_discussion))
            ListRow(
                title = stringResource(R.string.contacts_discussion),
                supporting = stringResource(R.string.contacts_discussionPlaceholder, name),
                leading = { Icon(AppIcons.Chat, contentDescription = null) },
                onClick = actions.onDiscussion,
                testTag = ContactsTags.DISCUSSION,
            )
        }
        val company = c.company
        if (company != null && c.companyId != null) {
            item(key = "activity.scope") { QuietLine(stringResource(R.string.contacts_activity_onlyThisPerson, name, company)) }
        }
        activityRows(
            state.activity,
            emptyText = { stringResource(R.string.contacts_activity_emptyContact) },
            onOlder = actions.onOlderActivity,
            onRetry = actions.onRetryActivity,
            olderTag = ContactsTags.ACTIVITY_OLDER,
        )
    }
    verifying?.let { a ->
        VerifySheet(onDismiss = { verifying = null }, onSubmit = { source, note -> verifying = null; actions.onVerify(a.id, source, note) })
    }
}

@Composable
private fun basisLine(basis: ListApprovalsDataItemSendGuardRecipientsItemBasis?): String =
    when (basis) {
        null, ListApprovalsDataItemSendGuardRecipientsItemBasis.UNKNOWN -> stringResource(R.string.contacts_followUps_noBasis)
        ListApprovalsDataItemSendGuardRecipientsItemBasis.CONSENT -> stringResource(R.string.contacts_followUps_allowed, stringResource(R.string.contacts_followUps_basis_consent))
        ListApprovalsDataItemSendGuardRecipientsItemBasis.CUSTOMER -> stringResource(R.string.contacts_followUps_allowed, stringResource(R.string.contacts_followUps_basis_customer))
        ListApprovalsDataItemSendGuardRecipientsItemBasis.PROFESSIONAL_INTEREST -> stringResource(R.string.contacts_followUps_allowed, stringResource(R.string.contacts_followUps_basis_professional_interest))
        ListApprovalsDataItemSendGuardRecipientsItemBasis.GENERIC_ADDRESS -> stringResource(R.string.contacts_followUps_allowed, stringResource(R.string.contacts_followUps_basis_generic_address))
    }

@Composable
private fun AddressCard(a: ListContactAddressesDataItem, canEdit: Boolean, onVerify: () -> Unit, onStale: () -> Unit, onArchive: () -> Unit) {
    val role = when (a.role) {
        ListContactAddressesDataItemRole.BILLING -> stringResource(R.string.contacts_addresses_role_billing)
        ListContactAddressesDataItemRole.DELIVERY -> stringResource(R.string.contacts_addresses_role_delivery)
        else -> stringResource(R.string.contacts_addresses_role_other)
    }
    val lines = listOfNotNull(
        a.name, a.company, a.street1, a.street2,
        listOfNotNull(a.postalCode, a.city).joinToString(" ").ifBlank { null },
        listOfNotNull(a.region, a.countryIso2).joinToString(" ").ifBlank { null },
    ).filter { it.isNotBlank() }
    val status = when {
        a.staleAt != null -> stringResource(R.string.contacts_addresses_stale)
        a.verified && a.verifiedAt != null -> stringResource(
            R.string.contacts_addresses_verified,
            displayTime(a.verifiedAt.orEmpty()),
            a.verifiedByName ?: stringResource(R.string.contacts_addresses_someone),
            sourceText(a.source),
        )
        else -> stringResource(R.string.contacts_addresses_notVerified)
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ContactsTags.address(a.id))) {
        Text(listOfNotNull(role, a.label).joinToString(" · "), style = MaterialTheme.typography.labelLarge)
        lines.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
        Text(status, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (canEdit) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = onVerify, modifier = Modifier.testTag(ContactsTags.addressVerify(a.id))) { Text(stringResource(R.string.contacts_addresses_verify)) }
                TextButton(onClick = onStale, modifier = Modifier.testTag(ContactsTags.addressStale(a.id))) {
                    Text(stringResource(if (a.staleAt == null) R.string.contacts_addresses_markStale else R.string.contacts_addresses_markCurrent))
                }
                TextButton(onClick = onArchive, modifier = Modifier.testTag(ContactsTags.addressArchive(a.id))) { Text(stringResource(R.string.contacts_addresses_archive)) }
            }
        }
    }
}

@Composable
private fun sourceText(source: ListContactAddressesDataItemSource?): String =
    when (source) {
        ListContactAddressesDataItemSource.PURCHASE_ORDER -> stringResource(R.string.contacts_addresses_source_purchase_order)
        ListContactAddressesDataItemSource.EMAIL -> stringResource(R.string.contacts_addresses_source_email)
        ListContactAddressesDataItemSource.PHONE_CALL -> stringResource(R.string.contacts_addresses_source_phone_call)
        else -> stringResource(R.string.contacts_addresses_source_other)
    }

/** Verify an address: what it was checked against, an optional note, then "Mark verified". */
@Composable
private fun VerifySheet(onDismiss: () -> Unit, onSubmit: (ListContactAddressesDataItemSource, String?) -> Unit) {
    var source by remember { mutableStateOf(ListContactAddressesDataItemSource.EMAIL) }
    var note by remember { mutableStateOf("") }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ContactsTags.VERIFY_SHEET)) {
        SectionTitle(stringResource(R.string.contacts_addresses_verify))
        QuietLine(stringResource(R.string.contacts_addresses_verifyHint))
        SectionTitle(stringResource(R.string.contacts_addresses_field_source))
        val options = listOf(
            ListContactAddressesDataItemSource.PURCHASE_ORDER to R.string.contacts_addresses_sourceOption_purchase_order,
            ListContactAddressesDataItemSource.EMAIL to R.string.contacts_addresses_sourceOption_email,
            ListContactAddressesDataItemSource.PHONE_CALL to R.string.contacts_addresses_sourceOption_phone_call,
            ListContactAddressesDataItemSource.OTHER to R.string.contacts_addresses_sourceOption_other,
        )
        options.forEach { (value, label) ->
            Row(
                Modifier.fillMaxWidth().selectable(selected = source == value, onClick = { source = value }, role = Role.RadioButton).padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = source == value, onClick = null)
                Text(stringResource(label), Modifier.padding(start = 8.dp))
            }
        }
        OutlinedTextField(
            value = note,
            onValueChange = { note = it.take(500) },
            label = { Text(stringResource(R.string.contacts_addresses_field_note)) },
            modifier = Modifier.fillMaxWidth().padding(16.dp),
        )
        PrimaryButton(stringResource(R.string.contacts_addresses_verifySubmit), onClick = { onSubmit(source, note) }, modifier = Modifier.padding(16.dp), testTag = ContactsTags.VERIFY_SUBMIT)
    }
}

/** Share: who in the organization sees it (private, org can view, org can edit); the rest of the sharing stays. */
@Composable
fun ShareSheet(name: String, sharing: GetContactSharingData, onDismiss: () -> Unit, onPick: (ListCompaniesDataItemOrgAccess) -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("contact.shareSheet")) {
        SectionTitle(stringResource(R.string.contacts_sharing_title, name))
        val options = listOf(
            Triple(ListCompaniesDataItemOrgAccess.NONE, R.string.contacts_sharing_private, R.string.contacts_sharing_privateHint),
            Triple(ListCompaniesDataItemOrgAccess.VIEWER, R.string.contacts_sharing_orgView, R.string.contacts_sharing_orgViewHint),
            Triple(ListCompaniesDataItemOrgAccess.EDITOR, R.string.contacts_sharing_orgEdit, R.string.contacts_sharing_orgEditHint),
        )
        options.forEach { (value, label, hint) ->
            Row(
                Modifier.fillMaxWidth()
                    .selectable(selected = sharing.orgAccess == value, enabled = sharing.canManage, onClick = { onPick(value) }, role = Role.RadioButton)
                    .padding(horizontal = 16.dp, vertical = 8.dp)
                    .testTag("contact.shareSheet.${value.wire}"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = sharing.orgAccess == value, onClick = null, enabled = sharing.canManage)
                Column(Modifier.padding(start = 8.dp)) {
                    Text(stringResource(label))
                    Text(stringResource(hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

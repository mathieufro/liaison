// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.auth.TwoFactorEnrollment
import sh.liaison.core.auth.TwoFactorStep
import sh.liaison.core.contract.GetNotificationConversationsData
import sh.liaison.core.contract.GetNotificationSettingsData
import sh.liaison.core.contract.GetNotificationSettingsDataApprovalReminder
import sh.liaison.core.contract.GetNotificationSettingsDataDigestCadence
import sh.liaison.core.contract.GetOnCallData
import sh.liaison.core.contract.GetOnCallDataSource
import sh.liaison.core.notifications.KindMode
import sh.liaison.core.notifications.NotificationKinds
import sh.liaison.core.notifications.NotificationSettingsClient
import sh.liaison.core.notifications.WorkHoursDraft
import sh.liaison.core.you.SidebarApps
import sh.liaison.core.you.SidebarAppsClient
import sh.liaison.mobile.R
import sh.liaison.mobile.admin.Muted
import sh.liaison.mobile.admin.ToggleRow
import sh.liaison.mobile.appsettings.catalogString
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.ui.BodyText
import sh.liaison.mobile.ui.Field
import sh.liaison.mobile.ui.FieldKind
import sh.liaison.mobile.ui.QuietAction

/** Test tags of Notifications, Sidebar and two-step verification under You. */
object YouSettingsTags {
    const val NOTIFICATIONS = "you.notifications"
    fun kind(group: String, mode: KindMode) = "you.notifications.kind.$group.${mode.name.lowercase()}"
    fun digest(c: GetNotificationSettingsDataDigestCadence) = "you.notifications.digest.${c.wire}"
    fun reminder(f: GetNotificationSettingsDataApprovalReminder) = "you.notifications.reminder.${f.wire}"
    fun day(d: Int) = "you.notifications.day.$d"
    const val WORK_START = "you.notifications.workStart"
    const val WORK_END = "you.notifications.workEnd"
    const val WORK_SAVE = "you.notifications.workSave"
    fun unmute(threadId: String) = "you.notifications.unmute.$threadId"
    fun onCall(id: String) = "you.notifications.onCall.$id"
    const val ON_CALL_SAVE = "you.notifications.onCallSave"
    const val SIDEBAR_ROW = "you.row.sidebar"
    const val SIDEBAR = "you.sidebar"
    fun sidebar(id: String) = "you.sidebar.switch.$id"
    const val TWO_FACTOR = "you.twoFactor"
    const val TWO_FACTOR_SEND = "you.twoFactor.send"
    const val TWO_FACTOR_EMAIL_CODE = "you.twoFactor.emailCode"
    const val TWO_FACTOR_CONTINUE = "you.twoFactor.continue"
    const val TWO_FACTOR_OPEN_APP = "you.twoFactor.openApp"
    const val TWO_FACTOR_SECRET = "you.twoFactor.secret"
    const val TWO_FACTOR_SAVED = "you.twoFactor.saved"
    const val TWO_FACTOR_CODE = "you.twoFactor.code"
    const val TWO_FACTOR_CONFIRM = "you.twoFactor.confirm"
    const val TWO_FACTOR_DONE = "you.twoFactor.done"
    const val TWO_FACTOR_GATE = "you.twoFactor.gate"
    const val TWO_FACTOR_GATE_SIGN_OUT = "you.twoFactor.gate.signOut"
}

/**
 * The apps hidden from the Work list, per server origin: Settings > Sidebar writes it, the Work
 * tab reads it (null: not read yet this session).
 */
object SidebarStore {
    val hidden = MutableStateFlow<Map<String, List<String>>>(emptyMap())

    suspend fun load(origin: String, api: LiaisonApi) {
        runCatching { SidebarAppsClient(api).hidden() }.onSuccess { list -> hidden.value = hidden.value + (origin to list) }
    }
}

@Composable
private fun text(key: String, fallback: String = key): String = catalogString(LocalContext.current, key) ?: fallback

/** You > Notifications: the web's kinds by section, email digest, approval reminders, work hours, muted conversations, on call. */
@Composable
fun NotificationSettingsSection(api: LiaisonApi) {
    val client = remember(api) { NotificationSettingsClient(api) }
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<GetNotificationSettingsData?>(null) }
    var conversations by remember { mutableStateOf<GetNotificationConversationsData?>(null) }
    var onCall by remember { mutableStateOf<GetOnCallData?>(null) }
    var failed by remember { mutableStateOf(false) }
    var saveFailed by remember { mutableStateOf(false) }
    var reload by remember { mutableStateOf(0) }
    LaunchedEffect(api, reload) {
        failed = false
        runCatching { client.load() }.onSuccess { data = it }.onFailure { failed = true }
        conversations = runCatching { client.conversations() }.getOrNull()
        onCall = runCatching { client.onCall() }.getOrNull()
    }
    fun save(block: suspend () -> GetNotificationSettingsData) {
        scope.launch { runCatching { block() }.onSuccess { data = it; saveFailed = false }.onFailure { saveFailed = true; reload++ } }
    }
    Column(Modifier.fillMaxWidth().testTag(YouSettingsTags.NOTIFICATIONS), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (saveFailed) Muted(stringResource(R.string.kernel_notificationSettings_saveFailed))
        val d = data
        if (d == null) {
            if (failed) {
                Muted(stringResource(R.string.kernel_notificationSettings_loadFailed))
                Padded { SecondaryButton(stringResource(R.string.kernel_notificationSettings_retry), { reload++ }) }
            }
            return@Column
        }
        SectionHeader(stringResource(R.string.kernel_notificationSettings_kindsTitle), Modifier.padding(horizontal = 16.dp))
        Muted(stringResource(R.string.kernel_notificationSettings_kindsHint))
        for (section in NotificationKinds.sections(d)) {
            section.labelKey?.let { Text(text(it, section.label), Modifier.padding(start = 16.dp, top = 8.dp), style = MaterialTheme.typography.labelLarge) }
            for (row in section.kinds) {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    Text(text(row.labelKey, row.label), style = MaterialTheme.typography.bodyLarge)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (mode in KindMode.entries) {
                            FilterChip(
                                selected = row.mode == mode,
                                onClick = {
                                    if (row.mode != mode) {
                                        data = NotificationKinds.withMode(d, row.id, mode)
                                        save { client.setMode(row.id, mode) }
                                    }
                                },
                                label = { Text(text(mode.key)) },
                                modifier = Modifier.testTag(YouSettingsTags.kind(row.id, mode)),
                            )
                        }
                    }
                }
            }
        }
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        SectionHeader(stringResource(R.string.kernel_notificationSettings_cadenceTitle), Modifier.padding(horizontal = 16.dp))
        Muted(stringResource(R.string.kernel_notificationSettings_cadenceHint))
        Choices(GetNotificationSettingsDataDigestCadence.entries.filter { it.wire.isNotEmpty() }, d.digestCadence, { text("kernel.settingsUi.digestCadence.${it.wire}") }, YouSettingsTags::digest) { c ->
            data = d.copy(digestCadence = c)
            save { client.setDigest(c) }
        }
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        SectionHeader(stringResource(R.string.kernel_notificationSettings_approvalReminderTitle), Modifier.padding(horizontal = 16.dp))
        Muted(stringResource(R.string.kernel_notificationSettings_approvalReminderHelp))
        Choices(GetNotificationSettingsDataApprovalReminder.entries.filter { it.wire.isNotEmpty() }, d.approvalReminder, { text("kernel.notificationSettings.approvalReminderOptions.${it.wire}") }, YouSettingsTags::reminder) { f ->
            data = d.copy(approvalReminder = f)
            save { client.setApprovalReminder(f) }
        }
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        WorkHours(d) { draft -> save { client.setWorkHours(draft) } }
        conversations?.let { c ->
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            SectionHeader(stringResource(R.string.kernel_notificationSettings_mutedTitle), Modifier.padding(horizontal = 16.dp))
            Muted(stringResource(R.string.kernel_notificationSettings_mutedHint))
            if (c.muted.isEmpty()) Muted(stringResource(R.string.kernel_notificationSettings_mutedEmpty))
            for (t in c.muted) {
                ConversationRow(t.title ?: stringResource(R.string.kernel_notificationSettings_untitledConversation), stringResource(R.string.kernel_notificationSettings_unmute), YouSettingsTags.unmute(t.threadId)) {
                    scope.launch { runCatching { client.unmute(t.threadId) }; conversations = runCatching { client.conversations() }.getOrNull() }
                }
            }
            SectionHeader(stringResource(R.string.kernel_notificationSettings_allPostsTitle), Modifier.padding(start = 16.dp, top = 8.dp))
            if (c.allPosts.isEmpty()) Muted(stringResource(R.string.kernel_notificationSettings_allPostsEmpty))
            for (t in c.allPosts) {
                ConversationRow(t.title ?: stringResource(R.string.kernel_notificationSettings_untitledConversation), stringResource(R.string.kernel_notificationSettings_mentionsOnly), YouSettingsTags.unmute(t.threadId)) {
                    scope.launch { runCatching { client.mentionsOnly(t.threadId) }; conversations = runCatching { client.conversations() }.getOrNull() }
                }
            }
        }
        onCall?.let { oc -> OnCall(oc) { ids -> scope.launch { runCatching { client.setOnCall(ids) }.onSuccess { onCall = it }.onFailure { saveFailed = true } } } }
    }
}

@Composable
private fun <T> Choices(options: List<T>, selected: T, label: @Composable (T) -> String, tag: (T) -> String, onPick: (T) -> Unit) {
    FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (o in options) {
            FilterChip(selected = o == selected, onClick = { if (o != selected) onPick(o) }, label = { Text(label(o)) }, modifier = Modifier.testTag(tag(o)))
        }
    }
}

@Composable
private fun ConversationRow(title: String, action: String, tag: String, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        QuietAction(action, onClick, tag)
    }
}

/** Work hours: start and end (`HH:mm`) and the days, saved together. */
@Composable
private fun WorkHours(d: GetNotificationSettingsData, onSave: (WorkHoursDraft) -> Unit) {
    var draft by remember(d.workHours) { mutableStateOf(WorkHoursDraft.of(d)) }
    SectionHeader(stringResource(R.string.kernel_notificationSettings_workHoursTitle), Modifier.padding(horizontal = 16.dp))
    Muted(stringResource(R.string.kernel_notificationSettings_workHoursHint))
    if (!d.workHours.explicit) Muted(stringResource(R.string.kernel_notificationSettings_workHoursDefault))
    Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Field(draft.start, { draft = draft.copy(start = it.take(5)) }, stringResource(R.string.kernel_workHoursStart), FieldKind.Text, YouSettingsTags.WORK_START, Modifier.weight(1f))
        Field(draft.end, { draft = draft.copy(end = it.take(5)) }, stringResource(R.string.kernel_workHoursEnd), FieldKind.Text, YouSettingsTags.WORK_END, Modifier.weight(1f))
    }
    val dayNames = remember { java.text.DateFormatSymbols.getInstance().shortWeekdays }
    FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (day in 0..6) {
            val on = day in draft.days
            FilterChip(selected = on, onClick = { draft = draft.copy(days = if (on) draft.days - day else draft.days + day) }, label = { Text(dayNames[day + 1]) }, modifier = Modifier.testTag(YouSettingsTags.day(day)))
        }
    }
    val problem = draft.problem()
    problem?.let { Muted(text(it.key)) }
    Padded { PrimaryButton(stringResource(R.string.kernel_notificationSettings_onCallSave), { onSave(draft) }, enabled = problem == null && draft != WorkHoursDraft.of(d), testTag = YouSettingsTags.WORK_SAVE) }
}

/** Who is on call: read by everyone, picked by an admin. */
@Composable
private fun OnCall(data: GetOnCallData, onSave: (List<String>) -> Unit) {
    HorizontalDivider(Modifier.padding(vertical = 8.dp))
    SectionHeader(stringResource(R.string.kernel_notificationSettings_onCallTitle), Modifier.padding(horizontal = 16.dp))
    Muted(stringResource(R.string.kernel_notificationSettings_onCallHint))
    when (data.source) {
        GetOnCallDataSource.ADMINS -> Muted(stringResource(R.string.kernel_notificationSettings_onCallDefault))
        GetOnCallDataSource.NOBODY -> Muted(stringResource(R.string.kernel_notificationSettings_onCallNobody))
        else -> Unit
    }
    if (!data.canEdit) {
        if (data.source == GetOnCallDataSource.LIST) Padded { BodyText(data.onCall.joinToString(", ") { it.name }) }
        Muted(stringResource(R.string.kernel_notificationSettings_onCallAdminOnly))
        return
    }
    val initial = remember(data) { data.onCall.map { it.id }.toSet() }
    var picked by remember(data) { mutableStateOf(initial) }
    for (m in data.members) {
        ToggleRow(m.name, m.id in picked, YouSettingsTags.onCall(m.id)) { on -> picked = if (on) picked + m.id else picked - m.id }
    }
    Padded { PrimaryButton(stringResource(R.string.kernel_notificationSettings_onCallSave), { onSave(picked.toList()) }, enabled = picked != initial, testTag = YouSettingsTags.ON_CALL_SAVE) }
}

/** You > Sidebar: which Work rows show (a display preference; hidden apps still open from search and links). */
@Composable
fun SidebarSection(api: LiaisonApi, origin: String) {
    val scope = rememberCoroutineScope()
    val client = remember(api) { SidebarAppsClient(api) }
    val all by SidebarStore.hidden.collectAsState()
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(api) { SidebarStore.load(origin, api) }
    Column(Modifier.fillMaxWidth().testTag(YouSettingsTags.SIDEBAR)) {
        Muted(stringResource(R.string.kernel_sidebarSettings_intro))
        val hidden = all[origin] ?: return@Column
        for (id in SidebarApps.WORK_ENTRIES) {
            val label = SidebarApps.labelKey(id)?.let { text(it, id) } ?: id
            ToggleRow(label, SidebarApps.shown(id, hidden), YouSettingsTags.sidebar(id)) { show ->
                val next = SidebarApps.toggled(hidden, id, show)
                SidebarStore.hidden.value = all + (origin to next)
                scope.launch {
                    runCatching { client.save(next) }
                        .onSuccess { saved -> failed = false; SidebarStore.hidden.value = SidebarStore.hidden.value + (origin to saved) }
                        .onFailure { failed = true; SidebarStore.hidden.value = SidebarStore.hidden.value + (origin to hidden) }
                }
            }
        }
        if (failed) Muted(stringResource(R.string.kernel_sidebarSettings_saveFailed))
        Muted(stringResource(R.string.kernel_sidebarSettings_note))
    }
}

/**
 * Two-step verification setup (web SecondFactorEnrollment): an emailed code, then the
 * authenticator (opened on this phone through its `otpauth://` link, or the secret typed in),
 * the recovery codes kept, and a code from the app. [onDone] runs once it is on.
 */
@Composable
fun TwoFactorSection(api: LiaisonApi, gated: Boolean = false, onDone: () -> Unit = {}) {
    val flow = remember(api) { TwoFactorEnrollment(api) }
    val state by flow.state.collectAsState()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var emailCode by remember { mutableStateOf("") }
    var appCode by remember { mutableStateOf("") }
    LaunchedEffect(state.step) { if (state.step == TwoFactorStep.DONE) onDone() }
    Column(Modifier.fillMaxWidth().testTag(YouSettingsTags.TWO_FACTOR), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (gated) Padded { BodyText(stringResource(R.string.kernel_secondFactorRequired_desc)) }
        when (state.step) {
            TwoFactorStep.VERIFY -> {
                if (!state.codeSent) {
                    Padded { PrimaryButton(stringResource(R.string.kernel_settingsUi_emailMeACode), { scope.launch { flow.sendCode() } }, enabled = !state.busy, testTag = YouSettingsTags.TWO_FACTOR_SEND) }
                } else {
                    Padded { Field(emailCode, { emailCode = it.filter(Char::isDigit).take(6) }, stringResource(R.string.native_twoFactor_emailCode), FieldKind.Code, YouSettingsTags.TWO_FACTOR_EMAIL_CODE) }
                    Padded { PrimaryButton(stringResource(R.string.kernel_common_continue), { scope.launch { flow.submitEmailCode(emailCode) } }, enabled = !state.busy && emailCode.length == 6, testTag = YouSettingsTags.TWO_FACTOR_CONTINUE) }
                    QuietAction(stringResource(R.string.kernel_settingsUi_resendCode), { scope.launch { flow.sendCode() } }, "you.twoFactor.resend", enabled = !state.busy)
                }
            }
            TwoFactorStep.SCAN -> {
                Padded { BodyText(stringResource(R.string.native_twoFactor_addToApp)) }
                state.otpauthUri?.let { uri ->
                    Padded {
                        SecondaryButton(stringResource(R.string.native_twoFactor_openApp), {
                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri))) }
                        }, testTag = YouSettingsTags.TWO_FACTOR_OPEN_APP)
                    }
                }
                state.secret?.let { secret ->
                    Muted(stringResource(R.string.native_twoFactor_secretLabel))
                    Padded { SelectionContainer { Text(secret.chunked(4).joinToString(" "), Modifier.testTag(YouSettingsTags.TWO_FACTOR_SECRET), style = MaterialTheme.typography.titleMedium) } }
                }
                if (state.recoveryCodes.isNotEmpty()) {
                    SectionHeader(stringResource(R.string.kernel_recoveryCodes), Modifier.padding(horizontal = 16.dp))
                    Muted(stringResource(R.string.kernel_settingsUi_saveTheseCodesSecurelyYouCan))
                    Padded { SelectionContainer { Text(state.recoveryCodes.joinToString("\n"), style = MaterialTheme.typography.bodyLarge) } }
                }
                Padded { PrimaryButton(stringResource(R.string.kernel_settingsUi_iVeSavedMyRecoveryCodes), flow::codesSaved, testTag = YouSettingsTags.TWO_FACTOR_SAVED) }
            }
            TwoFactorStep.CONFIRM -> {
                Padded { Field(appCode, { appCode = it.filter(Char::isDigit).take(6) }, stringResource(R.string.native_twoFactor_appCode), FieldKind.Code, YouSettingsTags.TWO_FACTOR_CODE) }
                Padded { PrimaryButton(stringResource(R.string.kernel_settingsUi_verifyAndEnable), { scope.launch { flow.confirm(appCode) } }, enabled = !state.busy && appCode.length == 6, testTag = YouSettingsTags.TWO_FACTOR_CONFIRM) }
            }
            TwoFactorStep.DONE -> Padded { BodyText(stringResource(R.string.kernel_twoFactorAuthenticationIsEnabled), Modifier.testTag(YouSettingsTags.TWO_FACTOR_DONE)) }
        }
        state.error?.let { Muted(text(it.key)) }
    }
}

/** Before the tabs, for an admin whose workspace requires two-step verification (web ProtectedRoute's gate). */
@Composable
fun SecondFactorGateScreen(api: LiaisonApi, onDone: () -> Unit, onSignOut: () -> Unit) {
    sh.liaison.mobile.ui.PageScaffold(onBack = null, testTag = YouSettingsTags.TWO_FACTOR_GATE) {
        sh.liaison.mobile.ui.PageTitle(stringResource(R.string.kernel_secondFactorRequired_title))
        TwoFactorSection(api, gated = true, onDone = onDone)
        QuietAction(stringResource(R.string.kernel_servers_signOut), onSignOut, YouSettingsTags.TWO_FACTOR_GATE_SIGN_OUT)
    }
}

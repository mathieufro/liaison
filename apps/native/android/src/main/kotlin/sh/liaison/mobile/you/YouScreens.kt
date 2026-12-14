// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.Hyphens
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.app.ProfileSummary
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.SettingsGlyph
import sh.liaison.mobile.designsystem.SettingsTint
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.shell.YouSectionRoute
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.BodyText
import sh.liaison.mobile.ui.P3Icons

/** What the You screens show. */
data class YouState(
    val profile: ProfileSummary?,
    val host: String,
    val appLockAvailable: Boolean,
    val appLockEnabled: Boolean,
    val notificationsEnabled: Boolean,
    val appVersion: String,
    val coreVersion: String,
    /** Servers, deletion and links (T2.9). */
    val extras: YouExtras = YouExtras(),
)

/**
 * You (charter tab:kernel:settings): the profile header, then the web You order —
 * Notifications, Security, App lock, Language, About — and Sign out set apart. No plan,
 * billing or usage row (S14).
 */
@Composable
fun YouScreen(
    state: YouState,
    offline: Boolean,
    onSection: (String) -> Unit,
    onAppLock: (Boolean) -> Unit,
    onSignOut: () -> Unit,
    /** You > Connections and AI: computers, connected tools, connectors, models, agent behavior. */
    onConnections: (() -> Unit)? = null,
    onReportBug: (() -> Unit)? = null,
    onAppSettings: (() -> Unit)? = null,
    /** You > Workspace admin: shown when the person holds an admin section's scope ([YouExtras.adminSections]). */
    onAdmin: (() -> Unit)? = null,
    /** You > Apps: the add-ons and their views (S32). */
    onApps: (() -> Unit)? = null,
) {
    var confirming by rememberSaveable { mutableStateOf(false) }
    TabPage(stringResource(R.string.kernel_youTitle), offline, AppTags.YOU) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
            ProfileHeader(state)
            HorizontalDivider()
            ServerRow(state.host)
            HorizontalDivider()
            YouRow(stringResource(R.string.kernel_youGroupNotifications), AppTags.YOU_NOTIFICATIONS, AppIcons.Notifications, SettingsTint.Red) { onSection(YouSectionRoute.NOTIFICATIONS) }
            YouRow(stringResource(R.string.kernel_security), AppTags.YOU_SECURITY, AppIcons.Shield, SettingsTint.Grey) { onSection(YouSectionRoute.SECURITY) }
            if (state.extras.api != null) {
                YouRow(stringResource(R.string.kernel_sidebarSettings_title), YouSettingsTags.SIDEBAR_ROW, AppIcons.Menu, SettingsTint.Teal) { onSection(YouSections.SIDEBAR) }
            }
            if (state.appLockAvailable) AppLockRow(state.appLockEnabled, onAppLock)
            YouRow(stringResource(R.string.kernel_youRowLanguage), AppTags.YOU_LANGUAGE, AppIcons.Translate, SettingsTint.Blue) { onSection(YouSectionRoute.LANGUAGE) }
            if (onApps != null) YouRow(stringResource(R.string.native_addons_appsRow), YouTags.APPS_ROW, AppIcons.Apps, SettingsTint.Indigo) { onApps() }
            if (onAppSettings != null) {
                YouRow(stringResource(R.string.native_appSettings_title), YouTags.APP_SETTINGS_ROW, LiaisonIcons.Build, SettingsTint.Orange) { onAppSettings() }
            }
            if (onAdmin != null && state.extras.adminSections) {
                YouRow(stringResource(R.string.native_admin_title), sh.liaison.mobile.admin.AdminTags.YOU_ROW, AppIcons.Work, SettingsTint.Grey) { onAdmin() }
            }
            if (state.extras.callsSettings) {
                YouRow(stringResource(R.string.calls_settings_title), sh.liaison.mobile.calls.CallTags.SETTINGS_ROW, AppIcons.Phone, SettingsTint.Green) { onSection(YouSectionRoute.CALLS) }
            }
            if (onConnections != null) {
                YouRow(stringResource(R.string.native_connections_title), sh.liaison.mobile.connections.ConnectionsTags.YOU_ROW, LiaisonIcons.Cloud, SettingsTint.Purple) { onConnections() }
            }
            YouRow(stringResource(R.string.native_servers_row), YouTags.SERVERS_ROW, AppIcons.Server, SettingsTint.Grey) { onSection(YouSections.SERVERS) }
            YouRow(stringResource(R.string.native_you_about), AppTags.YOU_ABOUT, AppIcons.Info, SettingsTint.Grey) { onSection(YouSectionRoute.ABOUT) }
            if (onReportBug != null) YouRow(stringResource(R.string.kernel_bugReport_title), YOU_REPORT_BUG, P3Icons.Bug, SettingsTint.Green) { onReportBug() }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                SecondaryButton(stringResource(R.string.kernel_servers_signOut), { confirming = true }, testTag = AppTags.YOU_SIGN_OUT)
            }
        }
    }
    if (confirming) {
        LiaisonAlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.native_you_signOutTitle, state.host)) },
            text = { Text(stringResource(R.string.native_you_signOutBody)) },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    onSignOut()
                }, modifier = Modifier.testTag(AppTags.SIGN_OUT_CONFIRM)) { Text(stringResource(R.string.kernel_servers_signOut)) }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }, modifier = Modifier.testTag(AppTags.SIGN_OUT_CANCEL)) {
                    Text(stringResource(R.string.native_kit_cancel))
                }
            },
        )
    }
}

@Composable
private fun ProfileHeader(state: YouState) {
    val name = state.profile?.name.orEmpty()
    Row(
        Modifier.fillMaxWidth().padding(16.dp).testTag(AppTags.YOU_PROFILE),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Avatar(name.ifEmpty { state.host }, size = 56.dp, seed = state.profile?.userId)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            if (name.isNotEmpty()) Text(name, style = MaterialTheme.typography.titleLarge)
            // One line when it fits; otherwise it wraps between characters (an address has no
            // words to break at), never with a hyphen and never cut.
            state.profile?.email?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodyMedium.copy(hyphens = Hyphens.None, lineBreak = LineBreak.Simple),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/** The server this account lives on, as its own row under the account (Settings' account details). */
@Composable
private fun ServerRow(host: String) {
    ListItem(
        headlineContent = { Text(stringResource(R.string.native_settings_server)) },
        supportingContent = {
            Text(host, style = MaterialTheme.typography.bodyMedium.copy(hyphens = Hyphens.None, lineBreak = LineBreak.Simple))
        },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth().testTag(YouTags.PROFILE_SERVER),
    )
}

@Composable
private fun YouRow(
    title: String,
    testTag: String,
    icon: ImageVector,
    tint: SettingsTint,
    supporting: String? = null,
    onClick: () -> Unit,
) {
    ListItem(
        leadingContent = { SettingsGlyph(tint, icon) },
        headlineContent = { Text(title) },
        supportingContent = supporting?.let { { Text(it) } },
        trailingContent = { Icon(AppIcons.ChevronRight, contentDescription = null) },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).testTag(testTag),
    )
}

/** The app lock switch: turning it on asks the biometric or screen lock first (the caller). */
@Composable
fun AppLockRow(enabled: Boolean, onChange: (Boolean) -> Unit) {
    ListItem(
        leadingContent = { SettingsGlyph(SettingsTint.Blue, AppIcons.Lock) },
        headlineContent = { Text(stringResource(R.string.native_you_appLock)) },
        supportingContent = { Text(stringResource(R.string.native_you_appLockHint)) },
        trailingContent = { Switch(checked = enabled, onCheckedChange = null) },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(value = enabled, role = Role.Switch, onValueChange = onChange)
            .testTag(AppTags.YOU_APP_LOCK),
    )
}

/** A screen under You. */
@Composable
fun YouSectionScreen(
    section: String,
    state: YouState,
    offline: Boolean,
    onBack: () -> Unit,
    onAppLock: (Boolean) -> Unit,
    onOpenSystemSettings: (String) -> Unit,
    onSection: (String) -> Unit = {},
) {
    val title = when (section) {
        YouSectionRoute.NOTIFICATIONS -> stringResource(R.string.kernel_youGroupNotifications)
        YouSectionRoute.SECURITY -> stringResource(R.string.kernel_security)
        YouSectionRoute.LANGUAGE -> stringResource(R.string.kernel_youRowLanguage)
        YouSections.SERVERS -> stringResource(R.string.native_servers_title)
        YouSections.DELETE_ACCOUNT -> stringResource(R.string.kernel_deleteAccount_title)
        YouSections.LICENCES -> stringResource(R.string.native_about_licences)
        YouSections.SIDEBAR -> stringResource(R.string.kernel_sidebarSettings_title)
        YouSections.TWO_FACTOR -> stringResource(R.string.kernel_secondFactorRequired_title)
        else -> stringResource(R.string.native_you_about)
    }
    val context = LocalContext.current
    // One flow per visit of the screen (a new visit starts again from the explanation),
    // the same one across a rotation, restored where it was after a process death.
    val flowId = rememberSaveable(section) { java.util.UUID.randomUUID().toString() }
    var saved by rememberSaveable(section) { mutableStateOf(ArrayList<String>()) }
    val deletion = remember(section, flowId) { if (section == YouSections.DELETE_ACCOUNT) state.extras.newDeletion(flowId, saved) else null }
    if (deletion != null) {
        LaunchedEffect(deletion) { deletion.state.collect { saved = ArrayList(it.saved()) } }
    }
    val licences = remember(section) { if (section == YouSections.LICENCES) Licences.load(context) else emptyList() }
    TabPage(title, offline, AppTags.YOU_SECTION, onBack = onBack) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            when (section) {
                YouSectionRoute.NOTIFICATIONS -> {
                    Padded { BodyText(stringResource(if (state.notificationsEnabled) R.string.native_you_notificationsOn else R.string.native_you_notificationsOff)) }
                    Padded { SecondaryButton(stringResource(R.string.native_you_openSystemSettings), { onOpenSystemSettings(section) }, testTag = AppTags.OPEN_SYSTEM_SETTINGS) }
                    state.extras.api?.let { api ->
                        HorizontalDivider()
                        NotificationSettingsSection(api)
                    }
                }
                YouSections.SIDEBAR -> state.extras.api?.let { SidebarSection(it, state.extras.origin) }
                YouSections.TWO_FACTOR -> state.extras.api?.let { TwoFactorSection(it) }
                YouSectionRoute.SECURITY -> {
                    if (state.appLockAvailable) {
                        AppLockRow(state.appLockEnabled, onAppLock)
                    } else {
                        Padded { BodyText(stringResource(R.string.native_you_appLockUnavailable), Modifier.testTag(YouTags.APP_LOCK_UNAVAILABLE)) }
                    }
                    HorizontalDivider()
                    val twoFactorOff = state.profile?.totpEnabled != true && state.extras.api != null
                    ListItem(
                        modifier = Modifier.testTag(YouTags.TWO_FACTOR).let { m -> if (twoFactorOff) m.clickable { onSection(YouSections.TWO_FACTOR) } else m },
                        headlineContent = { Text(stringResource(R.string.kernel_twoFactorAuthentication)) },
                        supportingContent = {
                            Text(stringResource(if (state.profile?.totpEnabled == true) R.string.kernel_twoFactorAuthenticationIsEnabled else R.string.native_you_twoFactorOff))
                        },
                        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
                    )
                    HorizontalDivider()
                    DeleteAccountRow { onSection(YouSections.DELETE_ACCOUNT) }
                }
                YouSections.SERVERS -> ServersSection(state.extras)
                YouSections.DELETE_ACCOUNT -> deletion?.let { AccountDeletionSection(it) }
                    ?: Padded { BodyText(stringResource(R.string.native_account_unavailable), Modifier.testTag(YouTags.DELETE_UNAVAILABLE)) }
                YouSections.LICENCES -> LicencesSection(licences, state.extras.onOpenUrl)
                YouSectionRoute.LANGUAGE -> {
                    Padded { BodyText(stringResource(R.string.native_you_languageBody)) }
                    Padded { SecondaryButton(stringResource(R.string.native_you_openSystemSettings), { onOpenSystemSettings(section) }, testTag = AppTags.OPEN_SYSTEM_SETTINGS) }
                }
                else -> {
                    Padded { BodyText(stringResource(R.string.native_you_appVersion, state.appVersion)) }
                    Padded { BodyText(stringResource(R.string.native_home_coreVersion, state.coreVersion)) }
                    Padded { BodyText(stringResource(R.string.kernel_youServerHost, state.host)) }
                    AboutLinks(state.extras, onSection)
                }
            }
        }
    }
}

/** The You row that opens Report a bug. */
const val YOU_REPORT_BUG = "you.row.reportBug"

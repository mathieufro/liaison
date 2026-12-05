// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.BodyText
import sh.liaison.mobile.ui.PageScaffold
import sh.liaison.mobile.ui.PageTitle
import sh.liaison.mobile.ui.QuietAction

/** S10: this app is below the server's minimum. One action: the store page. */
@Composable
fun ClientUpdateScreen(onUpdate: () -> Unit) {
    PageScaffold(testTag = AppTags.CLIENT_UPDATE) {
        EmptyState(
            title = stringResource(R.string.native_update_requiredTitle),
            body = stringResource(R.string.native_update_requiredBody),
            icon = AppIcons.Update,
            actionLabel = stringResource(R.string.native_update_requiredAction),
            onAction = onUpdate,
        )
    }
}

/** The server predates what this app needs: name it; nothing to do on the phone. */
@Composable
fun ServerUpdateScreen(host: String, onBack: (() -> Unit)?) {
    PageScaffold(onBack = onBack, testTag = AppTags.SERVER_UPDATE) {
        EmptyState(
            title = stringResource(R.string.native_update_serverTitle),
            body = stringResource(R.string.native_update_serverBody, host),
            icon = AppIcons.Server,
        )
    }
}

/**
 * The workspace is suspended or closed for billing (web OrgSuspendedPage): one sentence,
 * the billing contact the server sent, and for an admin while access remains the date
 * until which the data can be exported (on the web). No Billing and nothing about paying
 * (S14). Retry asks the server again; Sign out leaves this server.
 */
@Composable
fun OrgSuspendedScreen(
    contact: String?,
    adminUntil: String?,
    onContact: (String) -> Unit,
    onRetry: () -> Unit,
    onSignOut: () -> Unit,
) {
    PageScaffold(testTag = AppTags.ORG_SUSPENDED) {
        PageTitle(stringResource(R.string.cloud_limits_suspended_title))
        BodyText(stringResource(R.string.cloud_limits_suspended_sentence))
        if (adminUntil != null) {
            BodyText(stringResource(R.string.cloud_limits_native_adminUntil, adminUntil), Modifier.testTag(AppTags.ORG_SUSPENDED_UNTIL))
        }
        if (contact != null) {
            BodyText(stringResource(R.string.cloud_limits_suspended_contact))
            QuietAction(contact, { onContact(contact) }, AppTags.ORG_SUSPENDED_CONTACT)
        }
        PrimaryButton(stringResource(R.string.native_kit_retry), onRetry, testTag = AppTags.ORG_SUSPENDED_RETRY)
        QuietAction(stringResource(R.string.cloud_limits_suspended_signOut), onSignOut, AppTags.ORG_SUSPENDED_SIGN_OUT)
    }
}

/** An ISO time as the person's long date ("10 January 2027"); null when it is not one. */
fun longDate(iso: String, locale: java.util.Locale = java.util.Locale.getDefault()): String? =
    runCatching {
        java.time.format.DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.LONG)
            .withLocale(locale)
            .format(java.time.Instant.parse(iso).atZone(java.time.ZoneId.systemDefault()))
    }.getOrNull()

/**
 * A link named another server (S12): the host, plainly, and the "not a Liaison Cloud
 * address" hint outside `*.liaison.sh`. Never a silent switch.
 */
@Composable
fun ConfirmServerScreen(host: String, isLiaisonCloud: Boolean, onConnect: () -> Unit, onCancel: () -> Unit) {
    PageScaffold(onBack = onCancel, testTag = AppTags.SERVER_CONFIRM) {
        val prompt = if (isLiaisonCloud) R.string.native_onboarding_cloudDeepLinkConfirm else R.string.native_onboarding_deepLinkConfirm
        PageTitle(stringResource(prompt))
        Text(host, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
        if (!isLiaisonCloud) BodyText(stringResource(R.string.native_signIn_notCloudHint))
        PrimaryButton(stringResource(R.string.native_onboarding_connectAction), onConnect, testTag = AppTags.SERVER_CONFIRM_CONNECT)
        QuietAction(stringResource(R.string.native_kit_cancel), onCancel, AppTags.SERVER_CONFIRM_CANCEL)
    }
}

/** The app lock: nothing of the workspace behind it, one action that asks again. */
@Composable
fun LockScreen(failed: Boolean, onUnlock: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(AppTags.LOCK)) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            EmptyState(
                title = stringResource(R.string.kernel_appLockTitle),
                body = if (failed) stringResource(R.string.kernel_appLockFailed) else null,
                icon = AppIcons.Lock,
                actionLabel = stringResource(R.string.kernel_appLockUnlock),
                onAction = onUnlock,
            )
        }
    }
}

/** The first frame, while the saved servers are read. */
@Composable
fun StartingScreen() {
    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(AppTags.STARTING)) {}
}

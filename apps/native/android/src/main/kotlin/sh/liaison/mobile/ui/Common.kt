// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.signin.SignInError

/**
 * A full screen of the app outside the tabs (onboarding, update, confirm): a top bar
 * with back when there is somewhere to go back to, and a scrolling column that keeps
 * clear of the keyboard and wraps at any font size.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PageScaffold(
    modifier: Modifier = Modifier,
    title: String? = null,
    onBack: (() -> Unit)? = null,
    testTag: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Scaffold(
        modifier = modifier.testTag(testTag),
        topBar = {
            TopAppBar(
                title = { if (title != null) Text(title) },
                navigationIcon = {
                    if (onBack != null) {
                        IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    }
                },
            )
        },
    ) { insets ->
        Box(Modifier.fillMaxSize().padding(insets).imePadding(), contentAlignment = Alignment.TopCenter) {
            Column(
                modifier = Modifier
                    .widthIn(max = 560.dp)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
                content = content,
            )
        }
    }
}

/** The screen's heading line. */
@Composable
fun PageTitle(text: String) {
    Text(text, style = MaterialTheme.typography.headlineSmall)
}

@Composable
fun BodyText(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = modifier)
}

/** A quiet link-style action under the main one. */
@Composable
fun QuietAction(text: String, onClick: () -> Unit, testTag: String, enabled: Boolean = true) {
    TextButton(onClick = onClick, enabled = enabled, modifier = Modifier.testTag(testTag)) { Text(text) }
}

enum class FieldKind { Email, Code, Password, Url, Text }

/** One labelled field; its error sits under it and is announced politely. */
@Composable
fun Field(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    kind: FieldKind,
    testTag: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    error: String? = null,
    imeAction: ImeAction = ImeAction.Done,
    onImeAction: () -> Unit = {},
    enabled: Boolean = true,
) {
    val keyboard = when (kind) {
        FieldKind.Email -> KeyboardType.Email
        FieldKind.Code -> KeyboardType.NumberPassword
        FieldKind.Password -> KeyboardType.Password
        FieldKind.Url -> KeyboardType.Uri
        FieldKind.Text -> KeyboardType.Text
    }
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        placeholder = placeholder?.let { { Text(it) } },
        singleLine = true,
        enabled = enabled,
        isError = error != null,
        supportingText = error?.let { { Text(it, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) } },
        visualTransformation = if (kind == FieldKind.Password) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = keyboard, imeAction = imeAction, autoCorrectEnabled = kind == FieldKind.Text),
        keyboardActions = KeyboardActions(onAny = { onImeAction() }),
        modifier = modifier.fillMaxWidth().testTag(testTag),
    )
}

/** A sign-in error in the web's wording (charter route:/login). */
@Composable
fun signInErrorText(error: SignInError): String =
    when (error) {
        SignInError.InvalidEmail -> stringResource(R.string.native_signIn_invalidEmail)
        SignInError.InvalidAddress -> stringResource(R.string.native_onboarding_addressInvalid)
        SignInError.Unreachable -> stringResource(R.string.native_onboarding_addressUnreachable)
        SignInError.CloudUnreachable -> stringResource(R.string.native_signIn_cloudUnreachable)
        SignInError.DidNotWork -> stringResource(R.string.kernel_auth_didNotWork)
        SignInError.Offline -> stringResource(R.string.kernel_cannotReachTheServer)
        SignInError.CheckNotFinished -> stringResource(R.string.native_onboarding_checkNotFinished)
        SignInError.CodeExpired -> stringResource(R.string.native_onboarding_codeExpired)
        SignInError.InvalidWorkspace -> stringResource(R.string.native_onboarding_cloudInvalid)
        SignInError.SignInExpired -> stringResource(R.string.native_onboarding_signInExpired)
        SignInError.TotpCodesExhausted -> stringResource(R.string.native_onboarding_totpCodesExhausted)
        is SignInError.TooManyAttempts -> stringResource(R.string.kernel_auth_tooManyAttempts, retryDelayText(error.retryAfterSeconds))
        is SignInError.Problem -> sh.liaison.mobile.appsettings.catalogString(androidx.compose.ui.platform.LocalContext.current, error.key)
            ?: stringResource(R.string.kernel_auth_didNotWork)
    }

/** "Try again in about 59 minutes": the web's units for a Retry-After (core [RetryDelay]). */
@Composable
fun retryDelayText(seconds: Long?): String {
    val delay = sh.liaison.core.auth.RetryDelay.of(seconds)
    val n = delay.n?.toString() ?: ""
    return when (delay.key) {
        "kernel.retryDelay.oneSecond" -> stringResource(R.string.kernel_retryDelay_oneSecond)
        "kernel.retryDelay.seconds" -> stringResource(R.string.kernel_retryDelay_seconds, n)
        "kernel.retryDelay.oneMinute" -> stringResource(R.string.kernel_retryDelay_oneMinute)
        "kernel.retryDelay.minutes" -> stringResource(R.string.kernel_retryDelay_minutes, n)
        "kernel.retryDelay.oneHour" -> stringResource(R.string.kernel_retryDelay_oneHour)
        "kernel.retryDelay.hours" -> stringResource(R.string.kernel_retryDelay_hours, n)
        else -> stringResource(R.string.kernel_retryDelay_moment)
    }
    }

/** Test tags of the app's own screens (the kit's are [sh.liaison.mobile.designsystem.KitTags]). */
object AppTags {
    const val BACK = "app.back"

    const val BRAND_MARK = "signin.brandMark"
    const val CLOUD_EMAIL = "signin.cloudEmail"
    const val CLOUD_EMAIL_FIELD = "signin.cloudEmail.field"
    const val CLOUD_CONTINUE = "signin.cloudEmail.continue"
    const val CLOUD_USE_PASSWORD = "signin.cloudEmail.usePassword"
    const val CLOUD_PASSWORD = "signin.cloudPassword"
    const val WORKSPACE_FIELD = "signin.cloudPassword.workspace"
    const val USE_SELF_HOSTED = "signin.useSelfHosted"
    const val CREATE_WORKSPACE = "signin.createWorkspace"
    const val CLOUD_CODE = "signin.cloudCode"
    const val CLOUD_WORKSPACES = "signin.cloudWorkspaces"
    const val SELF_HOSTED = "signin.selfHosted"
    const val ADDRESS_FIELD = "signin.selfHosted.field"
    const val CONNECT = "signin.selfHosted.connect"
    const val USE_CLOUD = "signin.useCloud"
    const val SERVER_EMAIL = "signin.serverEmail"
    const val EMAIL_FIELD = "signin.email.field"
    const val CONTINUE_WITH_EMAIL = "signin.serverEmail.continue"
    const val USE_PASSWORD = "signin.usePassword"
    const val CODE = "signin.code"
    const val CODE_FIELD = "signin.code.field"
    const val VERIFY_CODE = "signin.code.verify"
    const val RESEND_CODE = "signin.code.resend"
    const val DIFFERENT_EMAIL = "signin.code.differentEmail"
    const val PASSWORD = "signin.password"
    const val PASSWORD_FIELD = "signin.password.field"
    const val SIGN_IN = "signin.password.signIn"
    const val USE_CODE = "signin.useCode"
    const val FORGOT_PASSWORD = "signin.password.forgot"
    const val JOIN = "signin.join"
    const val JOIN_NAME = "signin.join.name"
    const val JOIN_SUBMIT = "signin.join.submit"
    const val JOIN_INVALID = "signin.join.invalid"
    const val RESET_REQUEST = "signin.reset.request"
    const val RESET_EMAIL = "signin.reset.email"
    const val RESET_SEND = "signin.reset.send"
    const val RESET_LINK = "signin.reset.link"
    const val RESET_LINK_FIELD = "signin.reset.link.field"
    const val RESET_LINK_CONTINUE = "signin.reset.link.continue"
    const val RESET_CONFIRM = "signin.reset.confirm"
    const val RESET_PASSWORD = "signin.reset.password"
    const val RESET_PASSWORD_AGAIN = "signin.reset.passwordAgain"
    const val RESET_SAVE = "signin.reset.save"
    const val RESET_DONE = "signin.reset.done"
    const val RESET_SIGN_IN = "signin.reset.signIn"
    const val TOTP = "signin.totp"
    const val TOTP_FIELD = "signin.totp.field"
    const val TOTP_VERIFY = "signin.totp.verify"
    const val TOTP_TOGGLE = "signin.totp.toggle"
    const val CONFIRM = "signin.confirm"
    const val CONFIRM_CONTINUE = "signin.confirm.continue"
    const val SIGNUP = "signup.form"
    const val SIGNUP_COMPANY = "signup.company"
    const val SIGNUP_NAME = "signup.name"
    const val SIGNUP_CONTINUE = "signup.continue"
    const val SIGNUP_CODE = "signup.code"
    const val SIGNUP_WAITING = "signup.waiting"
    const val SIGNUP_RESEND = "signup.resend"
    const val SIGNUP_AGAIN = "signup.startAgain"
    const val SIGNUP_CANCEL = "signup.cancel"
    const val SIGNUP_SIGN_IN = "signup.signIn"

    const val SERVER_CONFIRM = "server.confirm"
    const val SERVER_CONFIRM_CONNECT = "server.confirm.connect"
    const val SERVER_CONFIRM_CANCEL = "server.confirm.cancel"
    const val CLIENT_UPDATE = "update.client"
    const val CLIENT_UPDATE_ACTION = "update.client.action"
    const val SERVER_UPDATE = "update.server"
    const val ORG_SUSPENDED = "org.suspended"
    const val ORG_SUSPENDED_UNTIL = "org.suspended.until"
    const val ORG_SUSPENDED_CONTACT = "org.suspended.contact"
    const val ORG_SUSPENDED_RETRY = "org.suspended.retry"
    const val ORG_SUSPENDED_SIGN_OUT = "org.suspended.signOut"
    const val LOCK = "lock.screen"
    const val LOCK_UNLOCK = "lock.unlock"
    const val STARTING = "app.starting"

    const val SHELL = "shell"
    fun tab(tab: String) = "shell.tab.$tab"
    const val HOME = "home.screen"
    fun homeRow(id: String) = "home.row.$id"
    const val WORK = "work.screen"
    const val SEARCH = "search.screen"
    const val ELSEWHERE = "elsewhere.screen"
    const val YOU = "you.screen"
    const val YOU_PROFILE = "you.profile"
    const val YOU_NOTIFICATIONS = "you.row.notifications"
    const val YOU_SECURITY = "you.row.security"
    const val YOU_APP_LOCK = "you.row.appLock"
    const val YOU_LANGUAGE = "you.row.language"
    const val YOU_ABOUT = "you.row.about"
    const val YOU_SIGN_OUT = "you.signOut"
    const val SIGN_OUT_CONFIRM = "you.signOut.confirm"
    const val SIGN_OUT_CANCEL = "you.signOut.cancel"
    const val YOU_SECTION = "you.section"
    const val OPEN_SYSTEM_SETTINGS = "you.openSystemSettings"
}

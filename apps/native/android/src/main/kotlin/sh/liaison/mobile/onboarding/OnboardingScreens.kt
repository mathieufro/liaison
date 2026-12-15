// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.onboarding

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.input.ImeAction
import kotlinx.coroutines.delay
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.signin.CloudWorkspace
import sh.liaison.mobile.signin.SignInError
import sh.liaison.mobile.signin.SignInFlow
import sh.liaison.mobile.signin.SignInStep
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.BodyText
import sh.liaison.mobile.ui.Field
import sh.liaison.mobile.ui.FieldKind
import sh.liaison.mobile.ui.PageScaffold
import sh.liaison.mobile.ui.PageTitle
import sh.liaison.mobile.ui.signInErrorText

/**
 * The onboarding flow on screen: one step at a time, system back steps back (predictive).
 * [onExit] (a sign-in opened from You, with a signed-in server to return to) puts a back
 * arrow on the flow's first screen too, as iOS has Cancel (P2W-20).
 */
@Composable
fun OnboardingHost(flow: SignInFlow, onExit: (() -> Unit)? = null) {
    val state by flow.state.collectAsState()
    BackHandler(enabled = state.canGoBack) { flow.back() }
    val onBack: (() -> Unit)? = if (state.canGoBack) ({ flow.back() }) else onExit
    val error = state.error?.let { signInErrorText(it) }
    val busy = state.busy
    when (val step = state.step) {
        SignInStep.CloudEmail -> CloudEmailScreen(
            error = error,
            busy = busy,
            offersCreate = flow.offersCreate,
            cloudUnreachable = state.error == SignInError.CloudUnreachable,
            onContinue = flow::submitCloudEmail,
            onSelfHosted = flow::useSelfHosted,
            onCreate = flow::createWorkspace,
            onPassword = flow::useCloudPassword,
            onBack = onBack,
        )
        is SignInStep.CloudPassword -> CloudPasswordScreen(step.email, error, busy, onBack, flow::submitCloudPassword)
        is SignInStep.CloudCode -> CodeScreen(
            email = step.email,
            error = error,
            busy = busy,
            resendAfterSeconds = step.resendAfterSeconds,
            onBack = onBack,
            onVerify = flow::submitCloudCode,
            onResend = flow::resendCloudCode,
            onDifferentEmail = { flow.back() },
            onPassword = null,
        )
        is SignInStep.CloudWorkspaces -> WorkspacesScreen(step.email, step.workspaces, busy, error, onBack, flow::chooseWorkspace)
        SignInStep.SelfHosted -> SelfHostedScreen(error, busy, onBack, flow::submitAddress, flow::useCloud)
        is SignInStep.ServerEmail -> ServerEmailScreen(step.server.label, error, busy, onBack, flow::submitServerEmail, flow::usePassword)
        is SignInStep.ServerCode -> CodeScreen(
            email = step.email,
            error = error,
            busy = busy,
            resendAfterSeconds = step.resendAfterSeconds,
            onBack = onBack,
            onVerify = flow::submitServerCode,
            onResend = flow::resendServerCode,
            onDifferentEmail = { flow.back() },
            onPassword = { flow.usePassword(step.email) },
        )
        is SignInStep.ServerPassword -> PasswordScreen(step.server.label, step.email, error, busy, onBack, flow::submitPassword, flow::useCodeInstead, flow::forgotPassword)
        is SignInStep.Join -> JoinScreen(step.server.label, step.valid, error, busy, onBack, flow::submitJoin)
        is SignInStep.ResetRequest -> ResetRequestScreen(step.email, error, busy, onBack, flow::submitResetRequest)
        is SignInStep.ResetLink -> ResetLinkScreen(error, busy, onBack, flow::submitResetLink)
        is SignInStep.ResetConfirm -> ResetConfirmScreen(error, busy, onBack, flow::submitNewPassword)
        is SignInStep.ResetDone -> ResetDoneScreen(onBack, flow::signInAfterReset)
        is SignInStep.Totp -> TotpScreen(step.recovery, error, busy, onBack, flow::submitTotp, flow::toggleRecovery)
        is SignInStep.Confirm -> ConfirmSignInScreen(step.workspaceName, step.accountEmail, error, busy, onBack, flow::confirm)
        SignInStep.Signup -> SignupScreen(error, busy, onBack, flow::submitSignup)
        is SignInStep.SignupCode -> CodeScreen(
            email = step.signup.email,
            error = error,
            busy = busy,
            resendAfterSeconds = step.signup.resendAfterSeconds,
            onBack = onBack,
            onVerify = flow::submitSignupCode,
            onResend = flow::resendSignupCode,
            onDifferentEmail = flow::cancelSignup,
            onPassword = null,
            testTag = AppTags.SIGNUP_CODE,
        )
        is SignInStep.SignupWaiting -> SignupWaitingScreen(
            email = step.signup.email,
            expired = step.expired,
            activated = step.activated,
            resent = step.resent,
            error = error,
            busy = busy,
            onResend = flow::resendActivation,
            onCancel = flow::cancelSignup,
            onStartAgain = flow::startSignupAgain,
            onSignIn = flow::signInAfterActivation,
        )
    }
}

/**
 * The app's icon over the screen's centred title: the first thing App Review sees
 * (d35 #22). The tile is the launcher icon's own layers (background colour, the mark),
 * so it stays the icon whatever the launcher's mask; decorative, the title says it.
 */
@Composable
private fun BrandHeader(title: String) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Box(
            modifier = Modifier
                .size(BRAND_TILE)
                .clip(RoundedCornerShape(BRAND_TILE * 0.225f))
                .background(colorResource(R.color.ic_launcher_background))
                .testTag(AppTags.BRAND_MARK),
            contentAlignment = Alignment.Center,
        ) {
            // The adaptive foreground is drawn on 108 units of which the middle 72 show.
            Image(
                painter = painterResource(R.drawable.ic_launcher_foreground),
                contentDescription = null,
                modifier = Modifier.requiredSize(BRAND_TILE * 1.5f),
            )
        }
        Text(
            text = title,
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().semantics { heading() },
        )
    }
}

private val BRAND_TILE = 64.dp

/** The screen's one filled action, across the column's width. */
@Composable
private fun WidePrimary(text: String, onClick: () -> Unit, enabled: Boolean = true, testTag: String) {
    PrimaryButton(text, onClick, modifier = Modifier.fillMaxWidth(), enabled = enabled, testTag = testTag)
}

/**
 * The other ways in, under the primary: centred, small and in the secondary colour so the
 * primary leads; still a full 48 dp touch target, and the text wraps at any font size.
 */
@Composable
private fun QuietAction(text: String, onClick: () -> Unit, testTag: String, enabled: Boolean = true) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant),
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(testTag),
    ) {
        Text(text, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
    }
}

/** The first screen (S12): Liaison Cloud, email first. */
@Composable
fun CloudEmailScreen(
    error: String?,
    busy: Boolean,
    offersCreate: Boolean,
    cloudUnreachable: Boolean,
    onContinue: (String) -> Unit,
    onSelfHosted: () -> Unit,
    onCreate: () -> Unit,
    onPassword: (String) -> Unit = {},
    onBack: (() -> Unit)? = null,
) {
    var email by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.CLOUD_EMAIL) {
        BrandHeader(stringResource(R.string.native_onboarding_cloudPrompt))
        Field(
            value = email,
            onValueChange = { email = it },
            label = stringResource(R.string.kernel_auth_email),
            placeholder = stringResource(R.string.kernel_auth_emailPlaceholder),
            kind = FieldKind.Email,
            testTag = AppTags.CLOUD_EMAIL_FIELD,
            error = error,
            onImeAction = { onContinue(email) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.native_onboarding_cloudAction), { onContinue(email) }, enabled = !busy, testTag = AppTags.CLOUD_CONTINUE)
        // The other ways in sit together under the primary, each a full touch target with no
        // gap between them (the secondary links of Claude's sign-in).
        Column {
            // The password alternate, one tap away (S12).
            QuietAction(stringResource(R.string.kernel_auth_signInWithPassword), { onPassword(email) }, AppTags.CLOUD_USE_PASSWORD)
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            // Kept visible (and first) when Cloud does not answer: the self-hosted path still works.
            QuietAction(stringResource(R.string.native_onboarding_cloudSelfHosted), onSelfHosted, AppTags.USE_SELF_HOSTED)
            if (offersCreate && !cloudUnreachable) {
                QuietAction(stringResource(R.string.native_signIn_createWorkspace), onCreate, AppTags.CREATE_WORKSPACE, enabled = !busy)
            }
        }
    }
}

/** "We sent a 6-digit code to …": one field, verify, a new code after its countdown. */
@Composable
fun CodeScreen(
    email: String,
    error: String?,
    busy: Boolean,
    resendAfterSeconds: Int,
    onBack: (() -> Unit)?,
    onVerify: (String) -> Unit,
    onResend: (() -> Unit)?,
    onDifferentEmail: () -> Unit,
    onPassword: (() -> Unit)?,
    testTag: String = AppTags.CODE,
) {
    var code by rememberSaveable { mutableStateOf("") }
    var wait by rememberSaveable(email) { mutableIntStateOf(resendAfterSeconds) }
    LaunchedEffect(wait) {
        if (wait > 0) {
            delay(1_000)
            wait -= 1
        }
    }
    PageScaffold(onBack = onBack, testTag = testTag) {
        PageTitle(stringResource(R.string.kernel_auth_signInCode))
        BodyText(stringResource(R.string.kernel_auth_codeSent, email))
        Field(
            value = code,
            onValueChange = { code = it.filter(Char::isLetterOrDigit).take(12) },
            label = stringResource(R.string.kernel_auth_signInCode),
            kind = FieldKind.Code,
            testTag = AppTags.CODE_FIELD,
            error = error,
            onImeAction = { onVerify(code) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.kernel_auth_verifyCode), { onVerify(code) }, enabled = !busy && code.isNotBlank(), testTag = AppTags.VERIFY_CODE)
        if (onResend != null) {
            val label = if (wait > 0) stringResource(R.string.kernel_auth_resendCodeIn, wait.toString()) else stringResource(R.string.kernel_auth_resendCode)
            QuietAction(label, {
                onResend()
                wait = resendAfterSeconds
            }, AppTags.RESEND_CODE, enabled = !busy && wait == 0)
        }
        if (onPassword != null) QuietAction(stringResource(R.string.kernel_auth_signInWithPassword), onPassword, AppTags.USE_PASSWORD)
        QuietAction(stringResource(R.string.kernel_auth_useDifferentEmail), onDifferentEmail, AppTags.DIFFERENT_EMAIL)
    }
}

/** One email, several workspaces: pick one, no second code (S12). */
@Composable
fun WorkspacesScreen(
    email: String,
    workspaces: List<CloudWorkspace>,
    busy: Boolean,
    error: String?,
    onBack: (() -> Unit)?,
    onChoose: (CloudWorkspace) -> Unit,
) {
    PageScaffold(onBack = onBack, testTag = AppTags.CLOUD_WORKSPACES) {
        PageTitle(stringResource(R.string.native_signIn_chooseWorkspace))
        BodyText(stringResource(R.string.native_signIn_chooseWorkspaceHint, email))
        if (error != null) BodyText(error)
        Column {
            for (w in workspaces) {
                ListRow(
                    title = w.name,
                    supporting = w.host,
                    onClick = if (busy) null else ({ onChoose(w) }),
                    testTag = "signin.workspace.${w.slug}",
                )
            }
        }
    }
}

/** "Use a self-hosted server": the Capacitor app's address screen and copy. */
@Composable
fun SelfHostedScreen(
    error: String?,
    busy: Boolean,
    onBack: (() -> Unit)?,
    onConnect: (String) -> Unit,
    onUseCloud: () -> Unit,
) {
    var address by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.SELF_HOSTED) {
        BrandHeader(stringResource(R.string.native_onboarding_addressPrompt))
        Field(
            value = address,
            onValueChange = { address = it },
            label = stringResource(R.string.native_signIn_addressLabel),
            placeholder = "liaison.example.com", // native-i18n-ignore: an example host name, not copy
            kind = FieldKind.Url,
            testTag = AppTags.ADDRESS_FIELD,
            error = error,
            onImeAction = { onConnect(address) },
            enabled = !busy,
        )
        BodyText(stringResource(R.string.native_onboarding_addressHelper))
        WidePrimary(stringResource(R.string.native_onboarding_connectAction), { onConnect(address) }, enabled = !busy, testTag = AppTags.CONNECT)
        QuietAction(stringResource(R.string.native_onboarding_useCloud), onUseCloud, AppTags.USE_CLOUD)
    }
}

/** A server that answered: email code first, the password one tap away. */
@Composable
fun ServerEmailScreen(
    host: String,
    error: String?,
    busy: Boolean,
    onBack: (() -> Unit)?,
    onContinue: (String) -> Unit,
    onPassword: (String) -> Unit,
) {
    var email by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.SERVER_EMAIL) {
        PageTitle(stringResource(R.string.kernel_servers_signingInTo, host))
        Field(
            value = email,
            onValueChange = { email = it },
            label = stringResource(R.string.kernel_auth_email),
            placeholder = stringResource(R.string.kernel_auth_emailPlaceholder),
            kind = FieldKind.Email,
            testTag = AppTags.EMAIL_FIELD,
            error = error,
            onImeAction = { onContinue(email) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.kernel_auth_continueWithEmail), { onContinue(email) }, enabled = !busy, testTag = AppTags.CONTINUE_WITH_EMAIL)
        QuietAction(stringResource(R.string.kernel_auth_signInWithPassword), { onPassword(email) }, AppTags.USE_PASSWORD)
    }
}

@Composable
fun PasswordScreen(
    host: String,
    initialEmail: String,
    error: String?,
    busy: Boolean,
    onBack: (() -> Unit)?,
    onSignIn: (String, String) -> Unit,
    onUseCode: () -> Unit,
    onForgot: ((String) -> Unit)? = null,
) {
    var email by rememberSaveable(initialEmail) { mutableStateOf(initialEmail) }
    var password by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.PASSWORD) {
        PageTitle(stringResource(R.string.kernel_servers_signingInTo, host))
        Field(
            value = email,
            onValueChange = { email = it },
            label = stringResource(R.string.kernel_auth_email),
            kind = FieldKind.Email,
            testTag = AppTags.EMAIL_FIELD,
            imeAction = ImeAction.Next,
            enabled = !busy,
        )
        Field(
            value = password,
            onValueChange = { password = it },
            label = stringResource(R.string.kernel_auth_password),
            kind = FieldKind.Password,
            testTag = AppTags.PASSWORD_FIELD,
            error = error,
            onImeAction = { onSignIn(email, password) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.kernel_auth_signIn), { onSignIn(email, password) }, enabled = !busy && password.isNotEmpty(), testTag = AppTags.SIGN_IN)
        QuietAction(stringResource(R.string.kernel_auth_signInWithEmailCode), onUseCode, AppTags.USE_CODE)
        if (onForgot != null) QuietAction(stringResource(R.string.kernel_auth_forgotPassword), { onForgot(email) }, AppTags.FORGOT_PASSWORD)
    }
}

/** An invitation (S13a, web Register with a token): the new member's name, then the account. */
@Composable
fun JoinScreen(host: String, valid: Boolean?, error: String?, busy: Boolean, onBack: (() -> Unit)?, onJoin: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.JOIN) {
        PageTitle(stringResource(R.string.kernel_createYourAccount))
        BodyText(host)
        when (valid) {
            false -> BodyText(stringResource(R.string.kernel_thisInvitationLinkIsInvalidOr), Modifier.testTag(AppTags.JOIN_INVALID))
            else -> {
                Field(
                    value = name,
                    onValueChange = { name = it },
                    label = stringResource(R.string.kernel_yourName),
                    kind = FieldKind.Text,
                    testTag = AppTags.JOIN_NAME,
                    error = error,
                    onImeAction = { onJoin(name) },
                    enabled = !busy && valid == true,
                )
                WidePrimary(stringResource(R.string.kernel_auth_createAccount), { onJoin(name) }, enabled = !busy && valid == true && name.isNotBlank(), testTag = AppTags.JOIN_SUBMIT)
            }
        }
    }
}

/** Forgot password (web ResetPassword): the email a reset link goes to. */
@Composable
fun ResetRequestScreen(initialEmail: String, error: String?, busy: Boolean, onBack: (() -> Unit)?, onSend: (String) -> Unit) {
    var email by rememberSaveable(initialEmail) { mutableStateOf(initialEmail) }
    PageScaffold(onBack = onBack, testTag = AppTags.RESET_REQUEST) {
        PageTitle(stringResource(R.string.kernel_resetPassword))
        Field(
            value = email,
            onValueChange = { email = it },
            label = stringResource(R.string.kernel_auth_email),
            kind = FieldKind.Email,
            testTag = AppTags.RESET_EMAIL,
            error = error,
            onImeAction = { onSend(email) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.kernel_auth_sendResetLink), { onSend(email) }, enabled = !busy && email.isNotBlank(), testTag = AppTags.RESET_SEND)
    }
}

/** The reset link was sent: paste it from the email (or open it on the web, which works too). */
@Composable
fun ResetLinkScreen(error: String?, busy: Boolean, onBack: (() -> Unit)?, onContinue: (String) -> Unit) {
    var link by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.RESET_LINK) {
        PageTitle(stringResource(R.string.kernel_resetPassword))
        BodyText(stringResource(R.string.kernel_auth_resetSent))
        Field(
            value = link,
            onValueChange = { link = it },
            label = stringResource(R.string.native_passwordReset_linkLabel),
            kind = FieldKind.Url,
            testTag = AppTags.RESET_LINK_FIELD,
            error = error,
            onImeAction = { onContinue(link) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.kernel_common_continue), { onContinue(link) }, enabled = !busy && link.isNotBlank(), testTag = AppTags.RESET_LINK_CONTINUE)
    }
}

/** A new password, typed twice (web ResetPasswordConfirm). */
@Composable
fun ResetConfirmScreen(error: String?, busy: Boolean, onBack: (() -> Unit)?, onSave: (String, String) -> Unit) {
    var password by rememberSaveable { mutableStateOf("") }
    var again by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.RESET_CONFIRM) {
        PageTitle(stringResource(R.string.kernel_setNewPassword))
        Field(password, { password = it }, stringResource(R.string.kernel_auth_newPassword), FieldKind.Password, AppTags.RESET_PASSWORD, imeAction = ImeAction.Next, enabled = !busy)
        Field(
            value = again,
            onValueChange = { again = it },
            label = stringResource(R.string.kernel_auth_confirmPassword),
            kind = FieldKind.Password,
            testTag = AppTags.RESET_PASSWORD_AGAIN,
            error = error,
            onImeAction = { onSave(password, again) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.kernel_resetPassword), { onSave(password, again) }, enabled = !busy && password.isNotEmpty() && again.isNotEmpty(), testTag = AppTags.RESET_SAVE)
    }
}

/** The password was reset (web passwordResetDone): back to the password screen. */
@Composable
fun ResetDoneScreen(onBack: (() -> Unit)?, onSignIn: () -> Unit) {
    PageScaffold(onBack = onBack, testTag = AppTags.RESET_DONE) {
        PageTitle(stringResource(R.string.kernel_resetPassword))
        BodyText(stringResource(R.string.kernel_passwordResetDone))
        WidePrimary(stringResource(R.string.kernel_auth_signIn), onSignIn, testTag = AppTags.RESET_SIGN_IN)
    }
}

/** A password in a named Liaison Cloud workspace (the alternate to the email code). */
@Composable
fun CloudPasswordScreen(
    initialEmail: String,
    error: String?,
    busy: Boolean,
    onBack: (() -> Unit)?,
    onSignIn: (String, String, String) -> Unit,
) {
    var workspace by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable(initialEmail) { mutableStateOf(initialEmail) }
    var password by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.CLOUD_PASSWORD) {
        PageTitle(stringResource(R.string.kernel_auth_signInWithPassword))
        Field(
            value = workspace,
            onValueChange = { workspace = it },
            label = stringResource(R.string.native_onboarding_cloudWorkspaceLabel),
            placeholder = stringResource(R.string.native_onboarding_cloudPlaceholder),
            kind = FieldKind.Text,
            testTag = AppTags.WORKSPACE_FIELD,
            imeAction = ImeAction.Next,
            enabled = !busy,
        )
        Field(
            value = email,
            onValueChange = { email = it },
            label = stringResource(R.string.kernel_auth_email),
            kind = FieldKind.Email,
            testTag = AppTags.EMAIL_FIELD,
            imeAction = ImeAction.Next,
            enabled = !busy,
        )
        Field(
            value = password,
            onValueChange = { password = it },
            label = stringResource(R.string.kernel_auth_password),
            kind = FieldKind.Password,
            testTag = AppTags.PASSWORD_FIELD,
            error = error,
            onImeAction = { onSignIn(workspace, email, password) },
            enabled = !busy,
        )
        WidePrimary(
            stringResource(R.string.kernel_auth_signIn),
            { onSignIn(workspace, email, password) },
            enabled = !busy && password.isNotEmpty() && workspace.isNotBlank(),
            testTag = AppTags.SIGN_IN,
        )
    }
}

@Composable
fun TotpScreen(
    recovery: Boolean,
    error: String?,
    busy: Boolean,
    onBack: (() -> Unit)?,
    onVerify: (String) -> Unit,
    onToggle: () -> Unit,
) {
    var code by rememberSaveable(recovery) { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.TOTP) {
        PageTitle(stringResource(R.string.kernel_twoFactorAuthentication))
        val prompt = if (recovery) R.string.kernel_auth_enterRecoveryCode else R.string.kernel_auth_enterAuthenticatorCode
        Field(
            value = code,
            onValueChange = { code = it.trim() },
            label = stringResource(prompt),
            kind = if (recovery) FieldKind.Text else FieldKind.Code,
            testTag = AppTags.TOTP_FIELD,
            error = error,
            onImeAction = { onVerify(code) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.kernel_auth_verify), { onVerify(code) }, enabled = !busy && code.isNotBlank(), testTag = AppTags.TOTP_VERIFY)
        val toggle = if (recovery) R.string.kernel_auth_useAuthenticatorCode else R.string.kernel_auth_useRecoveryCode
        QuietAction(stringResource(toggle), onToggle, AppTags.TOTP_TOGGLE)
    }
}

/** A handoff link: the workspace and the account, continue only if the user asked for it. */
@Composable
fun ConfirmSignInScreen(
    workspaceName: String,
    accountEmail: String,
    error: String?,
    busy: Boolean,
    onBack: (() -> Unit)?,
    onContinue: () -> Unit,
) {
    PageScaffold(onBack = onBack, testTag = AppTags.CONFIRM) {
        PageTitle(stringResource(R.string.kernel_auth_magicLinkConfirmTitle, workspaceName))
        BodyText(stringResource(R.string.kernel_auth_magicLinkConfirmAccount, accountEmail))
        BodyText(stringResource(R.string.kernel_auth_magicLinkConfirmHint))
        if (error != null) BodyText(error)
        WidePrimary(stringResource(R.string.kernel_auth_magicLinkContinue), onContinue, enabled = !busy, testTag = AppTags.CONFIRM_CONTINUE)
    }
}

/** Android only (D10): create a Cloud workspace. Neutral copy, no price, plan or link (S14). */
@Composable
fun SignupScreen(
    error: String?,
    busy: Boolean,
    onBack: (() -> Unit)?,
    onContinue: (company: String, name: String, email: String) -> Unit,
) {
    var company by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    PageScaffold(onBack = onBack, testTag = AppTags.SIGNUP) {
        PageTitle(stringResource(R.string.native_signIn_createWorkspace))
        BodyText(stringResource(R.string.native_signup_intro))
        Field(company, { company = it }, stringResource(R.string.native_signup_company), FieldKind.Text, AppTags.SIGNUP_COMPANY, imeAction = ImeAction.Next, enabled = !busy)
        Field(name, { name = it }, stringResource(R.string.kernel_auth_fullName), FieldKind.Text, AppTags.SIGNUP_NAME, imeAction = ImeAction.Next, enabled = !busy)
        Field(
            value = email,
            onValueChange = { email = it },
            label = stringResource(R.string.kernel_auth_email),
            placeholder = stringResource(R.string.kernel_auth_emailPlaceholder),
            kind = FieldKind.Email,
            testTag = AppTags.EMAIL_FIELD,
            error = error,
            onImeAction = { onContinue(company, name, email) },
            enabled = !busy,
        )
        WidePrimary(stringResource(R.string.native_onboarding_cloudAction), { onContinue(company, name, email) }, enabled = !busy, testTag = AppTags.SIGNUP_CONTINUE)
    }
}

/**
 * "We've emailed you how to activate your workspace" (S13b, S14): Resend and Cancel, and
 * no price, plan, button or link to pay. Expired: a neutral restart. Activated (paid on
 * the web): sign in with the signup's email.
 */
@Composable
fun SignupWaitingScreen(
    email: String,
    expired: Boolean,
    activated: Boolean,
    resent: Boolean,
    error: String?,
    busy: Boolean,
    onResend: () -> Unit,
    onCancel: () -> Unit,
    onStartAgain: () -> Unit,
    onSignIn: () -> Unit,
) {
    PageScaffold(testTag = AppTags.SIGNUP_WAITING) {
        when {
            expired -> {
                PageTitle(stringResource(R.string.native_signup_expiredTitle))
                BodyText(stringResource(R.string.native_signup_expiredBody))
                WidePrimary(stringResource(R.string.native_signup_startAgain), onStartAgain, testTag = AppTags.SIGNUP_AGAIN)
            }
            activated -> {
                PageTitle(stringResource(R.string.native_signup_activatedTitle))
                BodyText(stringResource(R.string.native_signup_activatedBody, email))
                if (error != null) BodyText(error)
                WidePrimary(stringResource(R.string.kernel_auth_signIn), onSignIn, enabled = !busy, testTag = AppTags.SIGNUP_SIGN_IN)
            }
            else -> {
                PageTitle(stringResource(R.string.native_signup_waitingTitle))
                BodyText(stringResource(R.string.native_signup_waitingBody))
                if (resent) BodyText(stringResource(R.string.native_signup_resent), Modifier)
                if (error != null) BodyText(error)
                QuietAction(stringResource(R.string.native_signup_resend), onResend, AppTags.SIGNUP_RESEND, enabled = !busy)
                QuietAction(stringResource(R.string.native_signup_cancel), onCancel, AppTags.SIGNUP_CANCEL, enabled = !busy)
            }
        }
    }
}

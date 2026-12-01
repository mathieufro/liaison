// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.sign

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.OpenClientActionResponseOpenKind
import sh.liaison.core.sign.SignFrame
import sh.liaison.core.sign.SignPage
import sh.liaison.core.sign.SignProblem
import sh.liaison.core.sign.SignRefusal
import sh.liaison.core.sign.SignState
import sh.liaison.core.sign.SignStep
import sh.liaison.mobile.R
import sh.liaison.mobile.contacts.ContactsPage
import sh.liaison.mobile.contacts.ContactsTags
import sh.liaison.mobile.contacts.QuietLine
import sh.liaison.mobile.contacts.SectionTitle
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.shell.displayTime

object SignTags {
    const val REFUSED = "sign.refused"
    const val CLOSED = "sign.closed"
    const val CLOSED_ACTION = "sign.closed.action"
    const val FAILED = "sign.failed"
    const val DOCUMENT = "sign.document"
    const val AS_TEXT = "sign.asText"
    const val DOWNLOAD = "sign.download"
    const val CONTINUE = "sign.continue"
    const val WAIT = "sign.wait"
    const val CODE = "sign.code"
    const val NAME = "sign.name"
    const val CAPACITY = "sign.capacity"
    const val RESEND = "sign.resend"
    const val VERIFY = "sign.verify"
    const val PHRASE = "sign.phrase"
    const val TYPED_NAME = "sign.typedName"
    const val DECIDE = "sign.decide"
    const val DECLINE = "sign.decline"
    const val DECLINE_CONFIRM = "sign.decline.confirm"
    const val PROBLEM = "sign.problem"
    const val DONE = "sign.done"
    fun page(n: Int) = "sign.page.$n"
}

data class SignActions(
    val onBack: () -> Unit = {},
    val onRetry: () -> Unit = {},
    val onReachedEnd: () -> Unit = {},
    val onReadAsText: () -> Unit = {},
    val onRetryDocument: () -> Unit = {},
    val onDownload: () -> Unit = {},
    val onContinue: () -> Unit = {},
    val onResend: () -> Unit = {},
    val onVerify: (String, String, String?) -> Unit = { _, _, _ -> },
    val onDecide: (String, String?) -> Unit = { _, _ -> },
    val onDecline: (String?) -> Unit = {},
    val onFrameAction: (SignFrame) -> Unit = {},
    /** The bytes of page n (a picture), loaded as the page comes into view. */
    val pageBytes: suspend (Int) -> ByteArray? = { null },
)

/**
 * Read and sign (charter tab:kernel:client_action), the member's own: the steps an outside
 * signer gets (Read, Who you are, then Sign / Accept / Approve, with Decline), in this
 * signed-in session. Continue and Sign stay off until the end of the document was shown;
 * the name, the words and the code are typed by the person (no autofill, no assist); a
 * decision is never sent offline, never queued and never twice. The link token is never
 * shown, copied or shared.
 */
@Composable
fun SignScreen(state: SignState, offline: Boolean, actions: SignActions, frameAsked: Boolean = false) {
    ContactsPage(stringResource(R.string.kernel_nav_readAndSign), offline, ContactsTags.SIGN, actions.onBack) {
        when (state) {
            SignState.Loading -> QuietLine(stringResource(R.string.client_action_page_doc_loading))
            SignState.LoadFailed -> ErrorState(title = stringResource(R.string.client_action_page_doc_failed), onRetry = actions.onRetry, testTag = SignTags.FAILED)
            is SignState.Refused -> EmptyState(title = refusalText(state.why), testTag = SignTags.REFUSED)
            is SignState.Closed -> ClosedFrame(state.frame, frameAsked, actions.onFrameAction)
            is SignState.Done -> Done(state)
            is SignState.Open -> OpenPage(state.page, offline, actions)
        }
    }
}

@Composable
private fun refusalText(why: SignRefusal): String =
    stringResource(
        when (why) {
            SignRefusal.NOT_YOUR_TURN -> R.string.kernel_staffSign_not_your_turn
            SignRefusal.SESSION_RESTRICTED -> R.string.kernel_staffSign_session_restricted
            SignRefusal.ANSWERED -> R.string.kernel_staffSign_answered
            SignRefusal.GONE -> R.string.kernel_staffSign_gone
        },
    )

@Composable
private fun ClosedFrame(frame: SignFrame, asked: Boolean, onAction: (SignFrame) -> Unit) {
    val f = frameTexts(frame)
    Column(Modifier.fillMaxSize().padding(16.dp).testTag(SignTags.CLOSED), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(f.title, style = MaterialTheme.typography.titleLarge)
        Text(f.why, style = MaterialTheme.typography.bodyMedium)
        if (asked) {
            Text(f.done, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            SecondaryButton(f.action, onClick = { onAction(frame) }, testTag = SignTags.CLOSED_ACTION)
        }
    }
}

private data class FrameTexts(val title: String, val why: String, val action: String, val done: String)

@Composable
private fun frameTexts(frame: SignFrame): FrameTexts {
    val org = frame.org
    val sender = frame.senderName
    return when (frame.state) {
        "expired" -> FrameTexts(stringResource(R.string.client_action_page_frame_expired_title), stringResource(R.string.client_action_page_frame_expired_why), stringResource(R.string.client_action_page_frame_expired_action, org), stringResource(R.string.client_action_page_frame_expired_done, sender))
        "used" -> FrameTexts(stringResource(R.string.client_action_page_frame_used_title), stringResource(R.string.client_action_page_frame_used_why), stringResource(R.string.client_action_page_frame_used_action), stringResource(R.string.client_action_page_frame_used_done))
        "revoked" -> FrameTexts(stringResource(R.string.client_action_page_frame_revoked_title, org), stringResource(R.string.client_action_page_frame_revoked_why), stringResource(R.string.client_action_page_frame_revoked_action, sender), stringResource(R.string.client_action_page_frame_revoked_done, sender))
        "declined" -> FrameTexts(stringResource(R.string.client_action_page_frame_declined_title), stringResource(R.string.client_action_page_frame_declined_why, sender), stringResource(R.string.client_action_page_frame_declined_action), stringResource(R.string.client_action_page_frame_declined_done, sender))
        "signed" -> FrameTexts(stringResource(R.string.client_action_page_frame_signed_title), stringResource(R.string.client_action_page_frame_signed_why), stringResource(R.string.client_action_page_frame_signed_action), stringResource(R.string.client_action_page_frame_signed_done))
        "attempts" -> FrameTexts(stringResource(R.string.client_action_page_frame_locked_title), stringResource(R.string.client_action_page_frame_locked_why, org), stringResource(R.string.client_action_page_frame_locked_action, org), stringResource(R.string.client_action_page_frame_locked_done, sender))
        "replaced" -> if (frame.next == "resend_link") {
            FrameTexts(stringResource(R.string.client_action_page_frame_replaced_title), stringResource(R.string.client_action_page_frame_replaced_why, org), stringResource(R.string.client_action_page_frame_replaced_action), stringResource(R.string.client_action_page_frame_replaced_done))
        } else {
            FrameTexts(stringResource(R.string.client_action_page_frame_replacedNoLink_title), stringResource(R.string.client_action_page_frame_replacedNoLink_why, org), stringResource(R.string.client_action_page_frame_replacedNoLink_action, org), stringResource(R.string.client_action_page_frame_replacedNoLink_done, sender))
        }
        else -> FrameTexts(stringResource(R.string.client_action_page_frame_ended_title), stringResource(R.string.client_action_page_frame_ended_why, org), stringResource(R.string.client_action_page_frame_ended_action, org), stringResource(R.string.client_action_page_frame_ended_done, org))
    }
}

@Composable
private fun Done(state: SignState.Done) {
    Column(Modifier.fillMaxSize().padding(16.dp).testTag(SignTags.DONE), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (state.decision == "declined") {
            Text(stringResource(R.string.client_action_page_declined_heading), style = MaterialTheme.typography.titleLarge)
            Text(stringResource(R.string.client_action_page_declined_bodyOwn), style = MaterialTheme.typography.bodyMedium)
        } else {
            Text(
                stringResource(
                    when (state.decision) {
                        "accepted" -> R.string.client_action_page_done_accept
                        "approved" -> R.string.client_action_page_done_approve
                        else -> R.string.client_action_page_done_sign
                    },
                ),
                style = MaterialTheme.typography.titleLarge,
            )
            Text(
                stringResource(if (state.decision == "signed") R.string.client_action_page_done_signCopy else R.string.client_action_page_done_otherCopy, state.copyTo),
                style = MaterialTheme.typography.bodyMedium,
            )
            Text(stringResource(R.string.client_action_page_done_toldOwn), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun OpenPage(page: SignPage, offline: Boolean, actions: SignActions) {
    val listState = rememberLazyListState()
    val atEnd by remember { derivedStateOf { listState.layoutInfo.visibleItemsInfo.any { it.key == "doc.end" } } }
    LaunchedEffect(atEnd, page.step) { if (atEnd && page.step == SignStep.READ) actions.onReachedEnd() }
    var declining by remember { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxSize(), state = listState) {
        item(key = "head") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    stringResource(
                        when (page.kind) {
                            OpenClientActionResponseOpenKind.ACCEPT -> R.string.client_action_page_askOwn_accept
                            OpenClientActionResponseOpenKind.APPROVE -> R.string.client_action_page_askOwn_approve
                            else -> R.string.client_action_page_askOwn_sign
                        },
                        page.org,
                    ),
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(page.title, style = MaterialTheme.typography.titleLarge)
                Text(stringResource(R.string.client_action_page_ref, page.ref), style = MaterialTheme.typography.bodySmall)
                Text(stringResource(R.string.client_action_page_openUntil, displayTime(page.validUntil)), style = MaterialTheme.typography.bodySmall)
                if (page.kind == OpenClientActionResponseOpenKind.SIGN) {
                    Text(stringResource(R.string.client_action_page_levelLead), style = MaterialTheme.typography.labelLarge)
                    Text(stringResource(R.string.client_action_page_levelBody), style = MaterialTheme.typography.bodySmall)
                }
                Text(stepsLine(page), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
        }
        if (declining) {
            // Decline asks first, inline (the reason is a field: no popup for typing).
            item(key = "decline") {
                DeclineConfirm(page, offline, onDismiss = { declining = false }, onConfirm = { reason -> declining = false; actions.onDecline(reason) })
            }
        }
        if (!declining) when (page.step) {
            SignStep.READ -> readItems(page, actions, onDecline = { declining = true })
            SignStep.IDENTITY -> item(key = "identity") { Identity(page, offline, actions) }
            SignStep.SIGN -> item(key = "sign") { Decide(page, offline, actions, onDecline = { declining = true }) }
        }
        page.problem?.let { p -> item(key = "problem") { QuietLine(problemText(p, page), Modifier.testTag(SignTags.PROBLEM)) } }
    }
}

@Composable
private fun stepsLine(page: SignPage): String {
    val third = when (page.kind) {
        OpenClientActionResponseOpenKind.ACCEPT -> R.string.client_action_page_steps_accept
        OpenClientActionResponseOpenKind.APPROVE -> R.string.client_action_page_steps_approve
        else -> R.string.client_action_page_steps_sign
    }
    val first = if (page.kind == OpenClientActionResponseOpenKind.SIGN) R.string.client_action_page_steps_read else R.string.client_action_page_steps_review
    val current = when (page.step) {
        SignStep.READ -> first
        SignStep.IDENTITY -> R.string.client_action_page_steps_identity
        SignStep.SIGN -> third
    }
    return stringResource(current)
}

private fun androidx.compose.foundation.lazy.LazyListScope.readItems(page: SignPage, actions: SignActions, onDecline: () -> Unit) {
    item(key = "read.head") {
        SectionTitle(stringResource(if (page.kind == OpenClientActionResponseOpenKind.SIGN) R.string.client_action_page_read_heading else R.string.client_action_page_read_reviewHeading))
        if (page.summary.isNotEmpty()) {
            QuietLine(stringResource(R.string.client_action_page_read_body))
            page.summary.forEach { (k, v) ->
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp)) {
                    Text(k, style = MaterialTheme.typography.labelMedium)
                    Text(v, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        Column(Modifier.padding(horizontal = 8.dp)) {
            TextButton(onClick = actions.onReadAsText, modifier = Modifier.testTag(SignTags.AS_TEXT)) { Text(stringResource(R.string.client_action_page_doc_asText)) }
            TextButton(onClick = actions.onDownload, modifier = Modifier.testTag(SignTags.DOWNLOAD)) { Text(stringResource(R.string.client_action_page_read_download)) }
        }
    }
    val text = page.text
    if (text != null) {
        item(key = "doc.text") {
            QuietLine(stringResource(R.string.client_action_page_doc_textLabel))
            Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(16.dp))
            QuietLine(stringResource(R.string.client_action_page_doc_textEnd))
        }
    }
    when {
        page.documentFailed -> item(key = "doc.failed") {
            QuietLine(stringResource(R.string.client_action_page_doc_failed))
            TextButton(onClick = actions.onRetryDocument, modifier = Modifier.padding(horizontal = 8.dp)) { Text(stringResource(R.string.client_action_page_doc_retry)) }
        }
        page.pages.isEmpty() -> item(key = "doc.loading") { QuietLine(stringResource(R.string.client_action_page_doc_loading)) }
        else -> {
            items(page.pages, key = { "doc.page.$it" }) { n -> PagePicture(n, actions.pageBytes) }
            item(key = "doc.end") { QuietLine(stringResource(R.string.client_action_page_doc_end)) }
        }
    }
    item(key = "read.actions") {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!page.reachedEnd) QuietLine(stringResource(R.string.client_action_page_read_wait), Modifier.testTag(SignTags.WAIT))
            PrimaryButton(
                stringResource(if (page.kind == OpenClientActionResponseOpenKind.SIGN) R.string.client_action_page_read_continue else R.string.client_action_page_read_continueOther),
                onClick = actions.onContinue,
                enabled = page.reachedEnd && !page.busy,
                testTag = SignTags.CONTINUE,
            )
            SecondaryButton(stringResource(R.string.client_action_page_read_decline), onClick = onDecline, testTag = SignTags.DECLINE)
        }
    }
}

@Composable
private fun PagePicture(n: Int, load: suspend (Int) -> ByteArray?) {
    val picture by produceState<ImageBitmap?>(null, n) {
        value = load(n)?.let { bytes -> BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }
    }
    val label = stringResource(R.string.client_action_page_doc_page, n.toString())
    Surface(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(SignTags.page(n)), tonalElevation = 1.dp) {
        val p = picture
        if (p == null) {
            Text(label, Modifier.fillMaxWidth().aspectRatio(PAGE_RATIO).padding(16.dp), style = MaterialTheme.typography.bodySmall)
        } else {
            Image(p, contentDescription = label, contentScale = ContentScale.FillWidth, modifier = Modifier.fillMaxWidth())
        }
    }
}

/** A4 portrait, the placeholder's shape until the picture arrives. */
private const val PAGE_RATIO = 0.707f

/** Text the person types themselves: no autofill, no suggestions, no autocorrect. */
private val typed = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Text, capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next)

@Composable
private fun Identity(page: SignPage, offline: Boolean, actions: SignActions) {
    var code by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var capacity by remember { mutableStateOf("") }
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.client_action_page_identity_heading), style = MaterialTheme.typography.titleMedium)
        val sentTo = page.codeSentTo
        Text(
            if (sentTo == null) stringResource(R.string.client_action_page_identity_sending, page.maskedEmail) else stringResource(R.string.client_action_page_identity_sent, sentTo),
            style = MaterialTheme.typography.bodyMedium,
        )
        OutlinedTextField(
            code,
            { code = it.filter(Char::isDigit).take(CODE_LENGTH) },
            label = { Text(stringResource(R.string.client_action_page_identity_code)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Next),
            modifier = Modifier.fillMaxWidth().testTag(SignTags.CODE),
        )
        OutlinedTextField(name, { name = it.take(200) }, label = { Text(stringResource(R.string.client_action_page_identity_name)) }, singleLine = true, keyboardOptions = typed, modifier = Modifier.fillMaxWidth().testTag(SignTags.NAME))
        OutlinedTextField(capacity, { capacity = it.take(200) }, label = { Text(stringResource(R.string.client_action_page_identity_capacity)) }, singleLine = true, keyboardOptions = typed, modifier = Modifier.fillMaxWidth().testTag(SignTags.CAPACITY))
        PrimaryButton(
            stringResource(R.string.client_action_page_identity_continue),
            onClick = { actions.onVerify(code, name, capacity) },
            enabled = code.length == CODE_LENGTH && name.isNotBlank() && !page.busy && !offline,
            testTag = SignTags.VERIFY,
        )
        TextButton(onClick = actions.onResend, enabled = !page.busy && !offline, modifier = Modifier.testTag(SignTags.RESEND)) { Text(stringResource(R.string.client_action_page_identity_resend)) }
        page.nextCodeAt?.let { QuietLine(stringResource(R.string.client_action_page_identity_resendAt, displayTime(it))) }
    }
}

private const val CODE_LENGTH = 6

@Composable
private fun Decide(page: SignPage, offline: Boolean, actions: SignActions, onDecline: () -> Unit) {
    var typedName by remember { mutableStateOf("") }
    var phrase by remember { mutableStateOf("") }
    val (heading, typeName, confirm, onlyYou, recorded) = when (page.kind) {
        OpenClientActionResponseOpenKind.ACCEPT -> listOf(R.string.client_action_page_accept_heading, R.string.client_action_page_accept_typeName, R.string.client_action_page_accept_confirm, R.string.client_action_page_accept_onlyYou, R.string.client_action_page_accept_recorded)
        OpenClientActionResponseOpenKind.APPROVE -> listOf(R.string.client_action_page_approve_heading, R.string.client_action_page_approve_typeName, R.string.client_action_page_approve_confirm, R.string.client_action_page_approve_onlyYou, R.string.client_action_page_approve_recorded)
        else -> listOf(R.string.client_action_page_sign_heading, R.string.client_action_page_sign_typeName, R.string.client_action_page_sign_confirm, R.string.client_action_page_sign_onlyYou, R.string.client_action_page_sign_recorded)
    }
    val askedPhrase = page.phrase
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(heading), style = MaterialTheme.typography.titleMedium)
        page.words?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
        if (askedPhrase != null) {
            Text(stringResource(R.string.client_action_page_sign_typePhrase, askedPhrase), style = MaterialTheme.typography.bodyMedium)
            QuietLine(stringResource(R.string.client_action_page_sign_phraseHint, page.senderName))
            OutlinedTextField(phrase, { phrase = it.take(400) }, singleLine = true, keyboardOptions = typed.copy(capitalization = KeyboardCapitalization.None), modifier = Modifier.fillMaxWidth().testTag(SignTags.PHRASE))
        }
        OutlinedTextField(typedName, { typedName = it.take(200) }, label = { Text(stringResource(typeName)) }, singleLine = true, keyboardOptions = typed, modifier = Modifier.fillMaxWidth().testTag(SignTags.TYPED_NAME))
        if (page.kind == OpenClientActionResponseOpenKind.SIGN) QuietLine(stringResource(R.string.client_action_page_sign_nameHint))
        Text(stringResource(onlyYou), style = MaterialTheme.typography.bodyMedium)
        QuietLine(stringResource(recorded))
        PrimaryButton(
            stringResource(confirm),
            onClick = { actions.onDecide(typedName, phrase.ifBlank { null }) },
            enabled = page.reachedEnd && typedName.isNotBlank() && (askedPhrase == null || phrase.isNotBlank()) && !page.busy && !offline,
            testTag = SignTags.DECIDE,
        )
        SecondaryButton(stringResource(R.string.client_action_page_sign_decline), onClick = onDecline, enabled = !page.busy, testTag = SignTags.DECLINE)
    }
}

@Composable
private fun DeclineConfirm(page: SignPage, offline: Boolean, onDismiss: () -> Unit, onConfirm: (String?) -> Unit) {
    var reason by remember { mutableStateOf("") }
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.client_action_page_decline_heading), style = MaterialTheme.typography.titleMedium)
        Text(stringResource(if (page.kind == OpenClientActionResponseOpenKind.SIGN) R.string.client_action_page_decline_bodySign else R.string.client_action_page_decline_bodyOther, page.senderName))
        OutlinedTextField(reason, { reason = it.take(2000) }, label = { Text(stringResource(R.string.client_action_page_decline_reason, page.senderName)) }, modifier = Modifier.fillMaxWidth())
        PrimaryButton(
            stringResource(R.string.client_action_page_decline_confirm),
            onClick = { onConfirm(reason.ifBlank { null }) },
            enabled = !offline && !page.busy,
            testTag = SignTags.DECLINE_CONFIRM,
        )
        TextButton(onClick = onDismiss, modifier = Modifier.testTag("sign.decline.back")) { Text(stringResource(R.string.client_action_page_decline_back)) }
    }
}

@Composable
private fun problemText(p: SignProblem, page: SignPage): String =
    when (p) {
        is SignProblem.WrongCode -> stringResource(R.string.client_action_page_identity_wrongCode, p.left.toString())
        SignProblem.CodeEnded -> stringResource(R.string.client_action_page_identity_codeEnded)
        is SignProblem.Paused -> stringResource(R.string.client_action_page_frame_attempts_done, p.retryAt?.let { displayTime(it) }.orEmpty())
        SignProblem.SendFailed -> stringResource(R.string.client_action_page_identity_sendFailed)
        SignProblem.NoMailOnDemo -> stringResource(R.string.client_action_page_identity_noMailOnDemo)
        SignProblem.NotShown -> stringResource(R.string.client_action_page_identity_notShown)
        SignProblem.InvalidText -> stringResource(R.string.client_action_page_identity_invalidText)
        SignProblem.NameNotDrawable -> stringResource(R.string.client_action_page_identity_nameNotDrawable)
        SignProblem.NameMismatch -> stringResource(R.string.client_action_page_sign_nameMismatch)
        SignProblem.PhraseMismatch -> stringResource(R.string.client_action_page_sign_phraseMismatch)
        SignProblem.ProofEnded -> stringResource(R.string.client_action_page_sign_proofEnded)
        SignProblem.VersionChanged -> stringResource(R.string.client_action_page_sign_versionChanged)
        SignProblem.Down -> stringResource(R.string.client_action_page_doc_failed)
        SignProblem.Offline -> stringResource(R.string.native_contacts_offlineRefused)
        SignProblem.Unsure -> stringResource(R.string.native_sign_unsure)
    }

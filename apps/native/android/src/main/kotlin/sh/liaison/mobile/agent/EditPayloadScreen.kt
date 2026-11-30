// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListApprovalsDataItemEditableFieldsItem
import sh.liaison.core.contract.ListApprovalsDataItemEditableFieldsItemWidget as Widget
import sh.liaison.mobile.R

/** How one editable field is typed on the phone, and how its text goes back to JSON. */
internal object PayloadFields {
    fun initial(field: ListApprovalsDataItemEditableFieldsItem, value: JsonElement?): String =
        when (field.widget) {
            Widget.TEXT, Widget.RICHTEXT -> (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: value?.takeIf { it !is JsonNull }?.pretty().orEmpty()
            Widget.NUMBER -> (value as? JsonPrimitive)?.content?.takeIf { it != "null" }.orEmpty()
            Widget.CHECKBOX -> ((value as? JsonPrimitive)?.booleanOrNull == true).toString()
            Widget.EMAIL_LIST -> (value as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }?.joinToString(", ")
                ?: (value as? JsonPrimitive)?.content.orEmpty()
            else -> value?.pretty().orEmpty()
        }

    /** The typed text as the payload value, or null when it is not a valid value of its kind. */
    fun parse(field: ListApprovalsDataItemEditableFieldsItem, text: String): JsonElement? =
        when (field.widget) {
            Widget.TEXT, Widget.RICHTEXT -> JsonPrimitive(text)
            Widget.NUMBER -> text.trim().takeIf { it.isNotEmpty() }?.toBigDecimalOrNull()?.let { JsonPrimitive(it) }
            Widget.CHECKBOX -> JsonPrimitive(text == "true")
            Widget.EMAIL_LIST -> JsonArray(
                text.split(',', ';', '\n').map { it.trim() }.filter { it.isNotEmpty() }.also { list ->
                    if (list.any { !EMAIL.matches(it) }) return null
                }.map { JsonPrimitive(it) },
            )
            else -> runCatching { Json.parseToJsonElement(text) }.getOrNull()
        }

    private val EMAIL = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")
}

/**
 * Edit a request's editable fields (web useEditableDraft), as a pushed screen with Cancel
 * and Save; Save posts the edited payload, bound to the version [item] the screen opened,
 * and the card then binds to the new version. When the request changed since, nothing is
 * saved: the screen says so and offers Reload ([onReload] reads the current version, which
 * the screen then shows, the fields reset to it).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditPayloadScreen(
    item: ListApprovalsDataItem,
    onSave: suspend (Map<String, JsonElement>) -> EditFailure?,
    onReload: suspend () -> Boolean,
    onClose: () -> Unit,
) {
    val texts = remember(item.id, item.payloadHash) {
        mutableStateMapOf<String, String>().apply { item.editableFields.forEach { put(it.field, PayloadFields.initial(it, item.currentPayload[it.field])) } }
    }
    var error by remember(item.id, item.payloadHash) { mutableStateOf<EditFailure?>(null) }
    var reloading by remember { mutableStateOf(false) }
    var invalid by remember { mutableStateOf<Set<String>>(emptySet()) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Scaffold(
        modifier = Modifier.testTag(AgentTags.EDIT_SCREEN),
        topBar = {
            TopAppBar(
                // The title sits in the content: at font scale 2.0 it wraps instead of being cut.
                title = {},
                navigationIcon = {
                    TextButton(onClick = onClose, modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.EDIT_CANCEL)) {
                        Text(stringResource(R.string.kernel_common_cancel))
                    }
                },
                actions = {
                    TextButton(
                        enabled = !saving && !reloading,
                        onClick = {
                            val parsed = item.editableFields.associate { f -> f.field to PayloadFields.parse(f, texts[f.field].orEmpty()) }
                            invalid = parsed.filterValues { it == null }.keys
                            if (invalid.isNotEmpty()) return@TextButton
                            val changed = parsed.mapValues { it.value!! }.filter { (k, v) -> item.currentPayload[k] != v }
                            if (changed.isEmpty()) {
                                onClose()
                                return@TextButton
                            }
                            saving = true
                            scope.launch {
                                val failure = onSave(changed)
                                saving = false
                                if (failure == null) onClose() else error = failure
                            }
                        },
                        modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.EDIT_SAVE),
                    ) { Text(stringResource(R.string.kernel_common_save)) }
                },
            )
        },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(
            Modifier.fillMaxSize().padding(insets).imePadding().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(stringResource(R.string.native_agent_editTitle), style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
            Text(approvalTitle(item), style = MaterialTheme.typography.titleMedium)
            error?.let { failure ->
                Text(failure.say.text(), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(AgentTags.EDIT_ERROR))
                if (failure.changed) {
                    TextButton(
                        enabled = !reloading,
                        onClick = {
                            reloading = true
                            scope.launch {
                                if (!onReload()) error = EditFailure(Say.Res(R.string.kernel_approvalsUi_err_offline), changed = true)
                                reloading = false
                            }
                        },
                        modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.EDIT_RELOAD),
                    ) { Text(stringResource(R.string.native_agent_editReload)) }
                }
            }
            for (f in item.editableFields) {
                val tag = AgentTags.editField(f.field)
                val bad = f.field in invalid
                when (f.widget) {
                    Widget.CHECKBOX -> Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(f.label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Switch(checked = texts[f.field] == "true", onCheckedChange = { texts[f.field] = it.toString() }, modifier = Modifier.testTag(tag))
                    }
                    else -> OutlinedTextField(
                        value = texts[f.field].orEmpty(),
                        onValueChange = { texts[f.field] = it },
                        label = { Text(f.label) },
                        isError = bad,
                        supportingText = if (bad) ({ Text(stringResource(R.string.native_agent_editInvalid)) }) else null,
                        singleLine = f.widget == Widget.NUMBER,
                        minLines = if (f.widget == Widget.TEXT || f.widget == Widget.NUMBER || f.widget == Widget.EMAIL_LIST) 1 else 4,
                        keyboardOptions = when (f.widget) {
                            Widget.NUMBER -> KeyboardOptions(keyboardType = KeyboardType.Decimal)
                            Widget.EMAIL_LIST -> KeyboardOptions(keyboardType = KeyboardType.Email)
                            else -> KeyboardOptions.Default
                        },
                        modifier = Modifier.fillMaxWidth().testTag(tag),
                    )
                }
            }
        }
    }
}

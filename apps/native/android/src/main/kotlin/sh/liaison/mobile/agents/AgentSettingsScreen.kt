// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.agents.AgentAccess
import sh.liaison.core.agents.AgentColor
import sh.liaison.core.agents.ModelChoice
import sh.liaison.core.agents.ModelOption
import sh.liaison.core.agents.SettingsDraft
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader

class SettingsActions(
    val onRetryTab: () -> Unit,
    val onEdit: (SettingsDraft) -> Unit,
    val onSave: () -> Unit,
    val onColor: (Int) -> Unit,
    val onChoosePicture: () -> Unit,
    val onRemovePicture: () -> Unit,
    val onArchive: () -> Unit,
)

/** The model field's label: Auto, a model, or the kept one this workspace no longer serves. */
@Composable
internal fun modelLabel(choice: ModelChoice): String = when (choice) {
    ModelChoice.Auto -> stringResource(R.string.kernel_agents_modelAuto)
    is ModelChoice.Listed -> choice.option.name
    is ModelChoice.Unavailable -> stringResource(R.string.kernel_agents_modelUnavailable, choice.id)
}

/** A model picker: Auto first, then the served models; the current one kept when no longer served. */
@Composable
internal fun ModelField(current: String?, options: List<ModelOption>, label: String, testTag: String, onPick: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column {
        OutlinedTextField(
            value = modelLabel(ModelChoice.of(current, options)),
            onValueChange = {},
            readOnly = true,
            label = { Text(label) },
            modifier = Modifier.fillMaxWidth().testTag(testTag),
            trailingIcon = { TextButton(onClick = { open = true }, modifier = Modifier.testTag("$testTag.pick")) { Text(stringResource(R.string.kernel_agentForms_edit)) } },
        )
        LiaisonDropdownMenu(open, { open = false }) {
            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_agents_modelAuto)) }, onClick = { open = false; onPick(null) })
            options.forEach { m -> DropdownMenuItem(text = { Text(m.name) }, onClick = { open = false; onPick(m.id) }) }
        }
    }
}

/**
 * Settings (an agents admin or the personal agent's owner): name, picture, colour, instructions,
 * model, purpose; Archive under Advanced for admins, one confirm naming the agent.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
internal fun SettingsTab(state: AgentPageState, access: AgentAccess, offline: Boolean, actions: SettingsActions) {
    val s = state.settings
    val draft = state.draft
    val page = state.page.value ?: return
    var archiving by remember { mutableStateOf(false) }
    when {
        draft == null && s.problem != null -> ErrorState(stringResource(R.string.kernel_agents_settingsLoadFailed), onRetry = actions.onRetryTab, testTag = AgentTags.TAB_FAILED)
        draft == null -> Skeleton("agents.settings.loading", 5)
        else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (access.isOwner) Text(stringResource(R.string.kernel_agents_ownerNote), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(draft.displayName, { actions.onEdit(draft.copy(displayName = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldName)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(AgentTags.SETTINGS_NAME))
            OutlinedTextField(
                page.detail.handle,
                {},
                readOnly = true,
                enabled = false,
                label = { Text(stringResource(R.string.kernel_agents_fieldHandle)) },
                supportingText = { Text(stringResource(R.string.kernel_agents_handleHint)) },
                modifier = Modifier.fillMaxWidth().testTag("agents.settings.handle"),
            )
            SectionHeader(stringResource(R.string.kernel_agents_fieldPicture))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                AgentDisc(page.detail.displayName, page.id, draft.color?.toLong() ?: page.detail.avatarColor, 48)
                SecondaryButton(stringResource(R.string.kernel_agents_choosePicture), actions.onChoosePicture, enabled = !offline && "picture" !in state.busy, testTag = AgentTags.PICTURE)
                if (page.detail.avatarUrl != null) TextButton(onClick = actions.onRemovePicture, enabled = "picture" !in state.busy, modifier = Modifier.testTag("agents.settings.removePicture")) { Text(stringResource(R.string.kernel_agents_removePicture)) }
            }
            Text(stringResource(R.string.kernel_agents_pictureHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            SectionHeader(stringResource(R.string.kernel_agents_fieldColor))
            Text(stringResource(R.string.kernel_agents_colorHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            val current = AgentColor.of(page.id, draft.color?.toLong() ?: page.detail.avatarColor)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                AgentColor.entries.forEach { c ->
                    val name = colorLabel(c)
                    val ring = if (c == current) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.surface
                    androidx.compose.foundation.layout.Box(
                        Modifier.size(48.dp).clip(CircleShape).border(3.dp, ring, CircleShape).padding(6.dp).clip(CircleShape).background(c.color())
                            .clickable(enabled = "color" !in state.busy) { actions.onColor(c.slot) }
                            .semantics { contentDescription = name; selected = c == current }
                            .testTag(AgentTags.color(c.slot)),
                    )
                }
            }
            OutlinedTextField(draft.purpose, { actions.onEdit(draft.copy(purpose = it)) }, label = { Text(stringResource(R.string.kernel_agents_purpose)) }, supportingText = { Text(stringResource(R.string.kernel_agents_purposeHint)) }, modifier = Modifier.fillMaxWidth().testTag("agents.settings.purpose"))
            OutlinedTextField(draft.instructions, { actions.onEdit(draft.copy(instructions = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldInstructions)) }, minLines = 4, modifier = Modifier.fillMaxWidth().testTag("agents.settings.instructions"))
            ModelField(draft.modelId, state.models, stringResource(R.string.kernel_agents_fieldModel), AgentTags.MODEL) { actions.onEdit(draft.copy(modelId = it)) }
            PrimaryButton(stringResource(if (state.saving) R.string.kernel_agents_saving else R.string.kernel_agents_save), actions.onSave, enabled = draft.canSave && !state.saving, testTag = AgentTags.SETTINGS_SAVE)
            if (access.canArchive) {
                SectionHeader(stringResource(R.string.kernel_agents_fieldAdvanced))
                SecondaryButton(stringResource(R.string.kernel_common_archive), { archiving = true }, enabled = "archive" !in state.busy && !state.archived, testTag = AgentTags.ARCHIVE)
            }
        }
    }
    if (archiving) {
        Confirm(stringResource(R.string.native_agents_archiveTitle, agentName(page.detail.displayName)), stringResource(R.string.kernel_common_archive), actions.onArchive, { archiving = false })
    }
}

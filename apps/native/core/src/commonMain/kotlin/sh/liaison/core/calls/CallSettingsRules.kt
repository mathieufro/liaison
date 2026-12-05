// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calls

import sh.liaison.core.contract.GetCallSettingsData
import sh.liaison.core.contract.GetCallSettingsDataTranscriptionReasonsItem
import sh.liaison.core.contract.GetCallsCapabilityDataReason

/** The health line's kind (web CallsSettings); each app maps it to its `calls.settings.health*` string. */
enum class CallHealthLine { OK, NOT_CONFIGURED, NEEDS_TLS, UNHEALTHY, DISABLED, UNKNOWN }

/** The transcript reasons the screen names, in the server's order (unknown ones dropped). */
enum class CallTranscriptReason(val wire: String) {
    NO_MODEL("no_transcription_model"),
    NO_KNOWLEDGE("knowledge_app_off"),
    OFF_BY_DEFAULT("off_by_default"),
}

/**
 * Workspace > Calls (settings:kernel:calls) as both apps draw it from GET /api/settings/calls:
 * the switches show only what the server answered; calm text, no alarm.
 */
object CallSettingsRules {
    fun health(data: GetCallSettingsData): CallHealthLine = when {
        data.available -> CallHealthLine.OK
        data.reason == GetCallsCapabilityDataReason.NOT_CONFIGURED -> CallHealthLine.NOT_CONFIGURED
        data.reason == GetCallsCapabilityDataReason.NEEDS_TLS -> CallHealthLine.NEEDS_TLS
        data.reason == GetCallsCapabilityDataReason.MEDIA_SERVER_UNHEALTHY -> CallHealthLine.UNHEALTHY
        data.reason == GetCallsCapabilityDataReason.DISABLED_BY_ADMIN -> CallHealthLine.DISABLED
        else -> CallHealthLine.UNKNOWN
    }

    /** The media server's reason for [CallHealthLine.UNHEALTHY], null when it gave none. */
    fun healthReason(data: GetCallSettingsData): String? = data.healthReason?.takeIf { it.isNotBlank() }

    /** "How to set up the media server": when the server is down, not when an admin switched calls off. */
    fun showsDocsLink(data: GetCallSettingsData): Boolean =
        !data.available && data.reason != GetCallsCapabilityDataReason.DISABLED_BY_ADMIN

    /** "Phones will not ring": neither APNs nor FCM credentials on the server. */
    fun phonesWillNotRing(data: GetCallSettingsData): Boolean = !data.ringing.apns && !data.ringing.fcm

    fun transcriptReasons(data: GetCallSettingsData): List<CallTranscriptReason> = data.transcription.reasons.mapNotNull {
        when (it) {
            GetCallSettingsDataTranscriptionReasonsItem.NO_TRANSCRIPTION_MODEL -> CallTranscriptReason.NO_MODEL
            GetCallSettingsDataTranscriptionReasonsItem.KNOWLEDGE_APP_OFF -> CallTranscriptReason.NO_KNOWLEDGE
            GetCallSettingsDataTranscriptionReasonsItem.OFF_BY_DEFAULT -> CallTranscriptReason.OFF_BY_DEFAULT
            GetCallSettingsDataTranscriptionReasonsItem.UNKNOWN -> null
        }
    }

    /** The self-hosting page "How to set up the media server" opens. */
    const val DOCS_URL = "https://github.com/mathieufro/liaison/blob/main/docs/self-hosting/calls.md"
}

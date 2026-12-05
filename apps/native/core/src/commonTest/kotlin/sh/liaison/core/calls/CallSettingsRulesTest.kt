// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calls

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import sh.liaison.core.contract.GetCallSettingsData
import sh.liaison.core.contract.GetCallSettingsDataRinging
import sh.liaison.core.contract.GetCallSettingsDataSettings
import sh.liaison.core.contract.GetCallSettingsDataTranscription
import sh.liaison.core.contract.GetCallSettingsDataTranscriptionReasonsItem as R
import sh.liaison.core.contract.GetCallsCapabilityDataReason as C

/** Workspace > Calls as both apps draw it (settings:kernel:calls). */
class CallSettingsRulesTest {
    private fun data(
        available: Boolean = true,
        reason: C? = null,
        healthReason: String? = null,
        apns: Boolean = true,
        fcm: Boolean = false,
        reasons: List<R> = emptyList(),
    ) = GetCallSettingsData(
        available = available, healthReason = healthReason, reason = reason,
        ringing = GetCallSettingsDataRinging(apns = apns, fcm = fcm),
        settings = GetCallSettingsDataSettings(enabled = true, transcriptionDefault = true),
        transcription = GetCallSettingsDataTranscription(available = reasons.isEmpty(), reasons = reasons),
    )

    @Test
    fun theHealthLineFollowsTheServer() {
        assertEquals(CallHealthLine.OK, CallSettingsRules.health(data()))
        assertEquals(CallHealthLine.NOT_CONFIGURED, CallSettingsRules.health(data(false, C.NOT_CONFIGURED)))
        assertEquals(CallHealthLine.NEEDS_TLS, CallSettingsRules.health(data(false, C.NEEDS_TLS)))
        assertEquals(CallHealthLine.UNHEALTHY, CallSettingsRules.health(data(false, C.MEDIA_SERVER_UNHEALTHY, "timeout")))
        assertEquals(CallHealthLine.DISABLED, CallSettingsRules.health(data(false, C.DISABLED_BY_ADMIN)))
        assertEquals(CallHealthLine.UNKNOWN, CallSettingsRules.health(data(false, C.HEALTH_UNKNOWN)))
        assertEquals("timeout", CallSettingsRules.healthReason(data(false, C.MEDIA_SERVER_UNHEALTHY, "timeout")))
        assertNull(CallSettingsRules.healthReason(data(false, C.MEDIA_SERVER_UNHEALTHY, " ")))
    }

    @Test
    fun theDocsLinkIsForADownServerNotForCallsSwitchedOff() {
        assertFalse(CallSettingsRules.showsDocsLink(data()))
        assertTrue(CallSettingsRules.showsDocsLink(data(false, C.NOT_CONFIGURED)))
        assertFalse(CallSettingsRules.showsDocsLink(data(false, C.DISABLED_BY_ADMIN)))
    }

    @Test
    fun phonesWillNotRingOnlyWithoutBothCredentials() {
        assertFalse(CallSettingsRules.phonesWillNotRing(data(apns = true, fcm = false)))
        assertFalse(CallSettingsRules.phonesWillNotRing(data(apns = false, fcm = true)))
        assertTrue(CallSettingsRules.phonesWillNotRing(data(apns = false, fcm = false)))
    }

    @Test
    fun transcriptReasonsKeepTheServersOrderAndDropUnknownOnes() {
        val r = CallSettingsRules.transcriptReasons(data(reasons = listOf(R.KNOWLEDGE_APP_OFF, R.UNKNOWN, R.NO_TRANSCRIPTION_MODEL)))
        assertEquals(listOf(CallTranscriptReason.NO_KNOWLEDGE, CallTranscriptReason.NO_MODEL), r)
        assertEquals("knowledge_app_off", r.first().wire)
    }
}

// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The room metadata the server writes for transcription (v 1), and the lock-screen line. */
class TranscriptionMetadataTest {
    @Test fun theServersSwitchOffShapeSaysOff() {
        assertTrue(TranscriptionMetadata.saysOff("""{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-30T10:15:02.123Z"}"""))
        // The room's start shape with transcription off from the beginning.
        assertTrue(TranscriptionMetadata.saysOff("""{"v":1,"transcription":false,"transcriptionOffAt":null}"""))
    }

    @Test fun onOrAnythingElseIsIgnored() {
        assertFalse(TranscriptionMetadata.saysOff("""{"v":1,"transcription":true,"transcriptionOffAt":null}"""))
        assertFalse(TranscriptionMetadata.saysOff(null))
        assertFalse(TranscriptionMetadata.saysOff(""))
        assertFalse(TranscriptionMetadata.saysOff("not json"))
        assertFalse(TranscriptionMetadata.saysOff("""{"v":2,"transcription":false}"""))
        assertFalse(TranscriptionMetadata.saysOff("""{"v":"1","transcription":false}"""))
        assertFalse(TranscriptionMetadata.saysOff("""{"transcription":false}"""))
        assertFalse(TranscriptionMetadata.saysOff("""{"v":1,"transcription":"false"}"""))
        assertFalse(TranscriptionMetadata.saysOff("""{"v":1}"""))
        assertFalse(TranscriptionMetadata.saysOff("""[1]"""))
    }

    private val t = CallStrings(
        "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "",
        transcribing = "Transcribing", transcriptionOff = "Transcription off", transcribingOtherDevice = "Transcribing on your other device",
    )

    private fun snap(phase: String, transcription: Boolean, recorder: String) =
        CallSnapshot(phase, "c", "t", null, null, "d", true, false, false, recorder, null, null, transcription = transcription)

    @Test fun theLockScreenShowsTheConsentState() {
        assertEquals("Transcribing", transcriptionLine(snap("connected", true, "recording"), t))
        assertEquals("Transcription off", transcriptionLine(snap("connected", false, "transcription_off"), t))
        assertEquals("Transcription off", transcriptionLine(snap("connected", true, "stopped"), t))
        assertEquals("Transcribing on your other device", transcriptionLine(snap("connecting", true, "other_device"), t))
        assertEquals("", transcriptionLine(snap("ringing", true, "idle"), t))
    }
}

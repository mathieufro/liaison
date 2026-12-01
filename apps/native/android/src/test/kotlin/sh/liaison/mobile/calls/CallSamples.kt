// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import sh.liaison.calls.LinkQuality
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetCallSettingsData
import sh.liaison.core.contract.ListCallGuestsDataItem

/** Sample data for the call surfaces (test data, not app copy), in the server's shapes. */
object CallSamples {
    /** 2026-11-28T09:05:07Z: the call started 09:00:00Z, so the duration reads 5:07. */
    const val NOW = 1_795_856_707_000L
    val CLAIRE = CallPerson("u2", "Claire Martin")
    val TOMAS = CallPerson("u3", "Tomas Weber")
    val ME = CallPerson("me", "Ada Lovelace")
    val PEOPLE = listOf(ME, CLAIRE, TOMAS)

    fun view(
        phase: String = "connected",
        transcription: Boolean = true,
        recorder: String = "recording",
        reconnecting: Boolean = false,
        group: Boolean = true,
        others: Boolean = true,
        mic: Boolean = true,
    ): ActiveCallView {
        val people = buildList {
            add(CallFx.participant("me:dev1", "Ada Lovelace", local = true, mic = mic))
            if (others) {
                add(CallFx.participant("u2:d", "Claire Martin", speaking = true, quality = LinkQuality.EXCELLENT))
                add(CallFx.participant("guest:g1", "Paul Durand (guest)", quality = LinkQuality.POOR, mic = false))
            }
        }
        return ActiveCallView(
            CallFx.snapshot(phase, transcription = transcription, recorder = recorder, participants = people, reconnecting = reconnecting, mic = mic),
            CallSession(CallFx.SERVER, CallFx.THREAD, if (group) "Returns" else "Claire Martin", if (group) null else "Claire Martin", group, CallFx.CALL, "2026-11-28T09:00:00.000Z"),
        )
    }

    private val NAMES = listOf(
        "Claire Martin", "Tomas Weber", "Nadia Benali", "Hugo Lefèvre", "Sofia Rossi", "Jonas Berg",
        "Amélie Faure", "Marco Bianchi", "Lena Vogel", "Yasmin Haddad", "Pierre Gautier", "Ines Duarte",
    )

    /**
     * [count] people in a group call (this device first, Claire speaking), optionally someone
     * sharing their screen ([sharer]: an index in the room) or this device presenting.
     */
    fun room(count: Int, sharer: Int? = null, presenting: Boolean = false): ActiveCallView {
        val people = (0 until count).map { i ->
            if (i == 0) {
                CallFx.participant("me:dev1", "Ada Lovelace", local = true).copy(sharing = presenting)
            } else {
                CallFx.participant("u$i:d", NAMES[(i - 1) % NAMES.size], speaking = i == 1, mic = i % 3 != 2)
                    .copy(sharing = sharer == i, screenTrack = if (sharer == i) "TR_screen$i" else null)
            }
        }
        val base = view()
        return base.copy(snapshot = base.snapshot.copy(participants = people, screenSharing = presenting))
    }

    /** A call transcript document's body, as the server writes it (D64). */
    const val TRANSCRIPT_BODY = "**Claire Martin** (09:00): The box for order 1042 arrived crushed.\n\n" +
        "**Ada Lovelace** (09:00): Then we ship a replacement this week.\n\n" +
        "**Paul Durand (guest)** (09:01): Thank you, Thursday works for me."

    val SETTINGS: GetCallSettingsData = ContractJson.decodeFromString(
        GetCallSettingsData.serializer(),
        """{"available":false,"reason":"media_server_unhealthy","healthReason":"connection refused","ringing":{"apns":false,"fcm":false},
           "settings":{"enabled":true,"transcriptionDefault":true},"transcription":{"available":false,"reasons":["no_transcription_model"]}}""",
    )

    val GUESTS: List<ListCallGuestsDataItem> = ContractJson.decodeFromString(
        kotlinx.serialization.builtins.ListSerializer(ListCallGuestsDataItem.serializer()),
        """[{"id":"g1","email":"paul@example.com","name":"Paul Durand","state":"in_call"},{"id":"g2","email":"lea@example.com","name":"Léa Roux","state":"withdrawn"}]""",
    )

    fun host(onDocument: (CallDocument) -> Unit = {}): CallCardHost =
        CallCardHost(me = "me", people = { id -> PEOPLE.firstOrNull { it.id == id } }, onDocument = onDocument)
}

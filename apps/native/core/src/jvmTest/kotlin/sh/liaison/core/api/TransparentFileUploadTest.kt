// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import io.ktor.client.request.forms.MultiPartFormDataContent
import io.ktor.http.HttpMethod
import io.ktor.utils.io.ByteChannel
import io.ktor.utils.io.readRemaining
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.io.readByteArray

/**
 * During a move to transparent, an attachment's content key (`ck`) and field key
 * (`fk`) travel in the multipart body with its bytes, never in the URL: request
 * lines end up in access logs and proxies.
 */
class TransparentFileUploadTest {
    private val ck = "Q0tfU0VDUkVUX2NvbnRlbnRfa2V5+/="
    private val fk = "RktfU0VDUkVUX2ZpZWxkX2tleQ+/="

    @Test
    fun theKeysAndBytesRideInAMultipartBodyAndNeverInTheUrl() = runTest {
        val server = FakeServer { json("""{"data":{"resealed":true}}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val bytes = byteArrayOf(0x25, 0x50, 0x44, 0x46, 0x00, 0x7f)

        assertTrue(api.applyMailboxTransparentFile("acc", "11111111-1111-4111-8111-111111111111", ck, fk, bytes).resealed)

        val seen = server.seen.single()
        assertEquals(HttpMethod.Post, seen.data.method)
        assertEquals("/api/mailbox/encryption/accounts/acc/make-transparent/files/11111111-1111-4111-8111-111111111111", seen.path)
        assertEquals("", seen.data.url.encodedQuery, "no query string at all")
        val url = seen.data.url.toString()
        assertFalse(url.contains("Q0tf") || url.contains("Rktf"), "no key in the URL")

        val content = seen.data.body as MultiPartFormDataContent
        assertTrue(content.contentType.toString().startsWith("multipart/form-data; boundary="))
        val channel = ByteChannel(autoFlush = true)
        launch {
            content.writeTo(channel)
            channel.flushAndClose()
        }
        val raw = channel.readRemaining().readByteArray()
        val text = raw.decodeToString()
        assertTrue(Regex("Content-Disposition: form-data; name=\"?ck\"?\r\n[^\r]*\r?\n?\r\n${Regex.escape(ck)}\r\n").containsMatchIn(text), text)
        assertTrue(Regex("Content-Disposition: form-data; name=\"?fk\"?\r\n[^\r]*\r?\n?\r\n${Regex.escape(fk)}\r\n").containsMatchIn(text), text)
        assertTrue(Regex("Content-Disposition: form-data; name=\"?file\"?; filename=\"file\"").containsMatchIn(text), "the bytes are a file part: $text")
        assertTrue(text.contains("Content-Type: application/octet-stream"))
        assertTrue(raw.toList().windowed(bytes.size).any { it == bytes.toList() }, "the file part holds the bytes as they are")

        for (line in server.logger.lines.value) {
            assertFalse(line.message.contains(ck) || line.message.contains(fk), "logged: ${line.message}")
        }
    }
}

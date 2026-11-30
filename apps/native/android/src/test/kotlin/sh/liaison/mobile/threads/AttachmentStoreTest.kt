// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import java.io.ByteArrayInputStream
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Opened attachments on disk: per server and user, safe names, gone with the session. */
class AttachmentStoreTest {
    private val root = Files.createTempDirectory("attachments").toFile()
    private val store = AttachmentStore(root)

    @After
    fun tearDown() {
        root.deleteRecursively()
    }

    @Test
    fun eachServerAndUserHasItsOwnFolderAndASignOutDeletesTheServers() {
        val a = store.target("https://a.example.com", "u1", "f1", "box.jpg").apply { parentFile!!.mkdirs(); writeText("a") }
        val other = store.target("https://a.example.com", "u2", "f1", "box.jpg")
        val b = store.target("https://b.example.com", "u1", "f2", "notes.pdf").apply { parentFile!!.mkdirs(); writeText("b") }
        assertNotEquals("another user never reads this one's file", a, other)
        assertTrue(a.canonicalPath.startsWith(root.canonicalPath))
        store.clearServer("https://a.example.com")
        assertFalse(a.exists())
        assertTrue("another server's files stay", b.exists())
        store.keepOnly(emptyList())
        assertFalse(b.exists())
    }

    @Test
    fun anUploadersFileNameNeverEscapesItsFolder() {
        for (name in listOf("..", ".", "", "../../evil", "a/b\\\\c.txt", "  ")) {
            val f = store.target("https://a.example.com", "u1", "f1", name)
            assertTrue(name, f.canonicalPath.startsWith(root.canonicalPath))
            assertFalse(name, f.name == ".." || f.name == "." || f.name.isBlank())
        }
        assertEquals("evil", store.target("https://a.example.com", "u1", "f1", "../../evil").name)
        assertEquals("f1", store.target("https://a.example.com", "u1", "f1", "..").name)
    }

    @Test
    fun aPickedFileIsReadOnlyUpToOneByteOverTheLimit() {
        assertEquals(5, AttachmentFiles.readAtMost(ByteArrayInputStream(ByteArray(5)), 10).size)
        assertEquals(11, AttachmentFiles.readAtMost(ByteArrayInputStream(ByteArray(1_000_000)), 10).size)
    }

    @Test
    fun onlyTheServersOwnOriginGetsTheBearer() {
        val origin = "https://liaison.example.com"
        assertTrue(ThreadFiles.sameOrigin("https://liaison.example.com/api/file-relay/x", origin))
        assertTrue(ThreadFiles.sameOrigin("https://liaison.example.com:443/x", origin))
        assertFalse(ThreadFiles.sameOrigin("http://liaison.example.com/x", origin))
        assertFalse(ThreadFiles.sameOrigin("https://liaison.example.com:8443/x", origin))
        assertFalse(ThreadFiles.sameOrigin("https://store.example.com/x", origin))
    }
}

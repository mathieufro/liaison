// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import android.content.Intent
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** A share from another app: only other apps' content, read once, handed to one conversation. */
@RunWith(RobolectricTestRunner::class)
class SharedInTest {
    @After
    fun tearDown() = SharedInbox.cancel()

    @Test
    fun onlyAnotherAppsContentUrisAreRead() {
        val pkg = "sh.liaison.mobile"
        assertTrue(SharedInbox.acceptable(Uri.parse("content://com.android.providers.media.documents/document/image%3A12"), pkg))
        assertFalse("a file path could name the app's own private files", SharedInbox.acceptable(Uri.parse("file:///data/data/sh.liaison.mobile/files/tokens"), pkg))
        assertFalse("the app's own provider would hand out its cache", SharedInbox.acceptable(Uri.parse("content://sh.liaison.mobile.attachments/attachments/x"), pkg))
        assertFalse(SharedInbox.acceptable(Uri.parse("content://sh.liaison.mobile/x"), pkg))
        assertFalse(SharedInbox.acceptable(Uri.parse("https://example.com/a.pdf"), pkg))
    }

    @Test
    fun aShareIsTakenOnceAndAnEmptyOneNeverWaits() {
        SharedInbox.offer(SharedIn(emptyList(), "  "))
        assertNull("nothing to send: no banner", SharedInbox.pending.value)
        val shared = SharedIn(emptyList(), "hello")
        SharedInbox.offer(shared)
        assertSame(shared, SharedInbox.take())
        assertNull("the next conversation opened does not take it again", SharedInbox.take())
    }

    @Test
    fun aSharedTextAndRefusedStreamsAreReadFromTheIntent() = runTest {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val intent = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, "see this")
            .putExtra(Intent.EXTRA_STREAM, Uri.parse("file:///data/data/${context.packageName}/files/secret"))
        assertTrue(SharedInbox.isShare(intent))
        val shared = SharedInbox.read(context, intent)
        assertEquals("see this", shared.text)
        assertEquals("a file:// stream is never read", 0, shared.files.size)
        assertFalse(SharedInbox.isShare(Intent(Intent.ACTION_VIEW)))
    }
}

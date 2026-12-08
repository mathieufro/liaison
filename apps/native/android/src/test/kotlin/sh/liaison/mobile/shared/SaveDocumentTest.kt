// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The save dialog gets the file's own type: a second copy is numbered "quote (1).pdf", not "quote.pdf (1)". */
@RunWith(RobolectricTestRunner::class)
class SaveDocumentTest {
    @Test
    fun theDialogGetsTheNameAndAConcreteType() {
        val intent = SaveDocument.intentFor(SaveDocument.Request("quote.pdf", "application/pdf"))
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, intent.action)
        assertEquals("application/pdf", intent.type)
        assertEquals("quote.pdf", intent.getStringExtra(Intent.EXTRA_TITLE))
    }

    @Test
    fun aWildcardOrUnknownTypeBecomesTheGenericBinaryType() {
        assertEquals("application/octet-stream", SaveDocument.concreteType("*/*"))
        assertEquals("application/octet-stream", SaveDocument.concreteType(""))
        assertEquals("application/octet-stream", SaveDocument.concreteType("image/*"))
        assertEquals("text/plain", SaveDocument.concreteType("Text/Plain; charset=utf-8"))
    }
}

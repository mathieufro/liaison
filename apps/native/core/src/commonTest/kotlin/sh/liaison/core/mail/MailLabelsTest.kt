// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.test.Test
import kotlin.test.assertEquals

class MailLabelsTest {
    @Test
    fun gmailSystemAndIdLabelsAreNotShown() {
        // The iOS list showed UNREAD, IMPORTANT, CATEGORY_PERSONAL and INBOX as chips on every row.
        val labels = listOf("UNREAD", "IMPORTANT", "CATEGORY_PERSONAL", "INBOX", "SPAM", "Label_42", "Suppliers")
        assertEquals(listOf("Suppliers"), MailLabels.visible(labels))
    }

    @Test
    fun readableLabelsStay() {
        assertEquals(listOf("Invoices", "VIP"), MailLabels.visible(listOf("Invoices", "VIP")))
    }
}

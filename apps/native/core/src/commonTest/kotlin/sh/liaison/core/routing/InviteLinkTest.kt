// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class InviteLinkTest {
    private val token = "invite-token-for-tests-0000"

    @Test
    fun theInvitationEmailsLinkNamesItsServerAndToken() {
        val link = InviteLink.parse("  https://liaison.example.com/register?token=$token \n")!!
        assertEquals("https://liaison.example.com", link.server.origin)
        assertEquals(token, link.token)
        assertEquals("https://liaison.example.com/register?token=$token", link.joinPage)
    }

    @Test
    fun aLinkWithoutItsSchemeOrWithAPortStillReadsAsAnInvitation() {
        assertEquals("https://liaison.example.com", InviteLink.parse("liaison.example.com/register?token=$token")!!.server.origin)
        assertEquals("https://liaison.example.com:8443", InviteLink.parse("https://liaison.example.com:8443/register?token=$token")!!.server.origin)
    }

    @Test
    fun anythingElseIsNotAnInvitation() {
        assertNull(InviteLink.parse("https://liaison.example.com"))
        assertNull(InviteLink.parse("https://liaison.example.com/register"))
        assertNull(InviteLink.parse("https://liaison.example.com/register?token=short"))
        assertNull(InviteLink.parse("https://liaison.example.com/register?token=$token&next=/x"))
        assertNull(InviteLink.parse("https://liaison.example.com/register?token=$token#x"))
        assertNull(InviteLink.parse("http://liaison.example.com/register?token=$token"), "plain http stays refused")
        assertNull(InviteLink.parse("/register?token=$token"))
    }
}

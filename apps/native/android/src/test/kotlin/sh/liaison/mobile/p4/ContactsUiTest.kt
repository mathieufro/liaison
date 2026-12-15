// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p4

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.longClick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.onAllNodesWithTag
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.contract.OpenClientActionResponseOpenKind
import sh.liaison.core.sign.SignPage
import sh.liaison.core.sign.SignState
import sh.liaison.core.sign.SignStep
import sh.liaison.mobile.contacts.CompanyAbilities
import sh.liaison.mobile.contacts.CompanyDetailScreen
import sh.liaison.mobile.contacts.CompanyDetailState
import sh.liaison.mobile.contacts.CompanyListScreen
import sh.liaison.mobile.contacts.CompanyListState
import sh.liaison.mobile.contacts.CompanyListActions
import sh.liaison.mobile.contacts.ContactDetailActions
import sh.liaison.mobile.contacts.ContactDetailScreen
import sh.liaison.mobile.contacts.ContactDetailState
import sh.liaison.mobile.contacts.ContactFilter
import sh.liaison.mobile.contacts.ContactListActions
import sh.liaison.mobile.contacts.ContactListScreen
import sh.liaison.mobile.contacts.ContactListState
import sh.liaison.mobile.contacts.ContactsTags
import sh.liaison.mobile.contacts.companyLine
import sh.liaison.mobile.contacts.PortalState
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.shell.LocalZone
import sh.liaison.mobile.sign.SignActions
import sh.liaison.mobile.sign.SignScreen
import sh.liaison.mobile.sign.SignTags

/** What a tap does on the contacts, companies and Read and sign screens (models: ContactsModelsTest). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp")
class ContactsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun set(content: @Composable () -> Unit) =
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalZone provides java.time.ZoneOffset.UTC) { content() }
            }
        }

    /** Brings [tag] into the lazy list's composition (rows below the fold are not composed). */
    private fun scrollTo(tag: String) = compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(tag))

    private val rows = listOf(
        ContactsFixtures.contact("c1", "Mia Rossi", "mia@halden.example", "Halden Studio", "+33 1 23 45 67 89"),
        ContactsFixtures.contact("c2", null, "noreply@shop.example", automated = true),
    )

    @Test
    fun aFailedLoadShowsRetryNeverTheEmptyState() {
        var retried = 0
        set { ContactListScreen(ContactListState(loading = false, failed = true), null, showCompanies = false, offline = false, actions = ContactListActions(onRefresh = { retried++ })) }
        compose.onNodeWithTag(ContactsTags.FAILED).assertExists()
        compose.onNodeWithTag(ContactsTags.EMPTY).assertDoesNotExist()
        compose.onNodeWithTag(sh.liaison.mobile.designsystem.KitTags.ERROR_STATE_RETRY).performClick()
        assertEquals(1, retried)
    }

    @Test
    fun anEmptySearchOffersAllSendersAndTheCompaniesEntryNeedsItsScope() {
        var all: Boolean? = null
        set {
            ContactListScreen(
                ContactListState(filter = ContactFilter(query = "zed"), items = emptyList(), total = 0, loading = false),
                null,
                showCompanies = false,
                offline = false,
                actions = ContactListActions(onAll = { all = it }),
            )
        }
        compose.onNodeWithTag(ContactsTags.COMPANIES_ENTRY).assertDoesNotExist()
        compose.onNodeWithText("No contacts match “zed”.").assertExists()
        compose.onNodeWithText("Search all senders instead").performClick()
        assertEquals(true, all)
    }

    @Test
    fun oneNotificationSendersChipTogglesThemOnAndOff() {
        val calls = mutableListOf<Boolean>()
        var state by androidx.compose.runtime.mutableStateOf(ContactListState(items = rows.take(1), total = 1, loading = false))
        set {
            ContactListScreen(
                state,
                ContactsFixtures.groups,
                showCompanies = true,
                offline = false,
                actions = ContactListActions(onAll = { calls += it; state = state.copy(filter = state.filter.copy(all = it)) }),
            )
        }
        // The People / Companies scope says People once; the chip under it is the senders toggle.
        compose.onAllNodesWithText("People").assertCountEquals(1)
        compose.onNodeWithTag(ContactsTags.FILTER_ALL).assertTextEquals("Notification senders").assertIsNotSelected()
        compose.onNodeWithTag(ContactsTags.FILTER_ALL).performClick()
        compose.onNodeWithTag(ContactsTags.FILTER_ALL).assertIsSelected()
        compose.onNodeWithTag(ContactsTags.FILTER_ALL).performClick()
        compose.onNodeWithTag(ContactsTags.FILTER_ALL).assertIsNotSelected()
        assertEquals(listOf(true, false), calls)
        compose.onNodeWithTag(ContactsTags.GROUP_FILTER).assertExists()
    }

    @Test
    fun onAContactsPageItsGroupsAreTickedAndATickLeavesTheGroup() {
        val picked = mutableListOf<String>()
        set {
            sh.liaison.mobile.contacts.GroupSheet(
                ContactsFixtures.groups, allowNew = true, onDismiss = {}, onPick = { picked += it.id }, onNew = {},
                memberOf = setOf("g1"),
            )
        }
        val g1 = ContactsFixtures.groups.first { it.id == "g1" }
        // Web AddToGroupMenu: the ticked group says the tap takes the contact out of it.
        compose.onNodeWithContentDescription("Remove from ${g1.name}").assertExists()
        compose.onNodeWithTag(ContactsTags.group("g1")).performClick()
        assertEquals(listOf("g1"), picked)
    }

    @Test
    fun selectModeAddsTheSelectionToAGroup() {
        var added: Pair<List<String>, String?>? = null
        set {
            ContactListScreen(
                ContactListState(items = rows, total = 2, loading = false),
                ContactsFixtures.groups,
                showCompanies = true,
                offline = false,
                actions = ContactListActions(onAddToGroup = { ids, g, _, done -> added = ids to g?.id; done() }),
            )
        }
        compose.onNodeWithTag(ContactsTags.COMPANIES_ENTRY).assertExists()
        compose.onNodeWithTag(ContactsTags.row("c1")).performTouchInput { longClick() }
        compose.onNodeWithText("1 selected").assertExists()
        compose.onNodeWithTag(ContactsTags.SELECTION_ADD).performClick()
        compose.onNodeWithTag(ContactsTags.group("g1")).performClick()
        assertEquals(listOf("c1") to "g1", added)
        compose.onNodeWithTag(ContactsTags.SELECTION).assertDoesNotExist()
    }

    @Test
    fun anUnnamedContactReadsItsEmailAndAnAutomatedOneSaysSo() {
        set { ContactListScreen(ContactListState(items = rows, total = 2, loading = false), null, showCompanies = false, offline = false, actions = ContactListActions()) }
        compose.onNodeWithText("noreply@shop.example").assertExists()
        compose.onNodeWithText("Detected as a notification or no-reply sender").assertExists()
    }

    @Test
    fun addressesAreReadOnlyWithoutEditRightsAndDeleteNeedsItsConfirm() {
        var deleted = 0
        val state = ContactDetailState(
            contact = ContactsFixtures.detail("c1", "Mia Rossi", "mia@halden.example", "Halden Studio", "co1", basis = "customer"),
            loading = false,
            addresses = listOf(ContactsFixtures.address("a1", verified = true)),
            canEditAddresses = false,
            activity = sh.liaison.mobile.contacts.ActivityState(ContactsFixtures.activity.items, emptyList(), null, loading = false),
        )
        set { ContactDetailScreen(state, offline = false, canWrite = true, actions = ContactDetailActions(onDelete = { deleted++ })) }
        scrollTo(ContactsTags.ADDRESSES_READ_ONLY)
        compose.onNodeWithTag(ContactsTags.ADDRESSES_READ_ONLY).assertExists()
        compose.onNodeWithTag(ContactsTags.addressVerify("a1")).assertDoesNotExist()
        scrollTo(ContactsTags.BASIS)
        compose.onNodeWithText("Sales follow-ups allowed: existing customer.").assertExists()
        compose.onNodeWithTag(ContactsTags.DETAIL_MENU).performClick()
        compose.onNodeWithTag(ContactsTags.DELETE).performClick()
        assertEquals("nothing deleted before the confirm", 0, deleted)
        compose.onNodeWithTag(ContactsTags.DELETE_CONFIRM).performClick()
        assertEquals(1, deleted)
    }

    @Test
    fun withoutWriteRightsNoMergeNoDelete() {
        val state = ContactDetailState(contact = ContactsFixtures.detail("c1", "Mia Rossi", "mia@halden.example"), loading = false, addresses = emptyList())
        set { ContactDetailScreen(state, offline = false, canWrite = false, actions = ContactDetailActions()) }
        compose.onNodeWithTag(ContactsTags.DETAIL_MENU).performClick()
        compose.onNodeWithTag(ContactsTags.MERGE).assertDoesNotExist()
        compose.onNodeWithTag(ContactsTags.DELETE).assertDoesNotExist()
        compose.onNodeWithTag(ContactsTags.TRUST).assertExists()
    }

    @Test
    fun aGoneContactSaysNotFound() {
        set { ContactDetailScreen(ContactDetailState(loading = false, notFound = true), offline = false, canWrite = true, actions = ContactDetailActions()) }
        compose.onNodeWithText("Contact not found").assertExists()
    }

    @Test
    fun newCompanyOnlyForPeopleWhoMayWriteCompanies() {
        val state = CompanyListState(items = listOf(ContactsFixtures.company("co1", "Halden Studio")), total = 1, loading = false)
        set { CompanyListScreen(state, canCreate = false, offline = false, actions = CompanyListActions()) }
        compose.onNodeWithTag(ContactsTags.COMPANIES_NEW).assertDoesNotExist()
        // A name per row (Apple Contacts): no count line, no "people · deal" line.
        compose.onNodeWithTag(ContactsTags.companyRow("co1")).assertExists()
        compose.onNodeWithText("3 people · Deal in Proposal").assertDoesNotExist()
        compose.onNodeWithTag(ContactsTags.COMPANIES_COUNT).assertDoesNotExist()
        compose.onNodeWithText("1 company, latest activity first").assertDoesNotExist()
        // Standalone (a link to the companies), it has no People / Companies scope.
        compose.onNodeWithTag(ContactsTags.SCOPE_PEOPLE).assertDoesNotExist()
    }

    @Test
    fun thePeopleCompaniesScopeSwapsTheListInPlace() {
        var opened: String? = null
        set {
            var companies by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }
            if (companies) {
                CompanyListScreen(
                    CompanyListState(items = listOf(ContactsFixtures.company("co1", "Halden Studio")), total = 1, loading = false),
                    canCreate = false,
                    offline = false,
                    actions = CompanyListActions(onOpen = { opened = it }),
                    onPeople = { companies = false },
                )
            } else {
                ContactListScreen(
                    ContactListState(items = rows, total = 2, loading = false),
                    null,
                    showCompanies = true,
                    offline = false,
                    actions = ContactListActions(onCompanies = { companies = true }),
                )
            }
        }
        compose.onNodeWithTag(ContactsTags.LIST).assertExists()
        compose.onNodeWithTag(ContactsTags.COMPANIES_ENTRY).performClick()
        compose.onNodeWithTag(ContactsTags.COMPANIES).assertExists()
        compose.onNodeWithTag(ContactsTags.LIST).assertDoesNotExist()
        compose.onNodeWithText("Contacts").assertExists()
        compose.onNodeWithTag(ContactsTags.companyRow("co1")).performClick()
        assertEquals("co1", opened)
        compose.onNodeWithTag(ContactsTags.SCOPE_PEOPLE).performClick()
        compose.onNodeWithTag(ContactsTags.LIST).assertExists()
        compose.onNodeWithTag(ContactsTags.row("c1")).assertExists()
    }

    @Test
    fun theCompanyIsAPersonsOnlySecondLine() {
        set { ContactListScreen(ContactListState(items = rows, total = 2, loading = false), null, showCompanies = false, offline = false, actions = ContactListActions()) }
        compose.onNodeWithText("Halden Studio").assertExists()
        compose.onNodeWithText("mia@halden.example").assertDoesNotExist()
        compose.onNodeWithText("mia@halden.example · Halden Studio").assertDoesNotExist()
        compose.onNodeWithTag(ContactsTags.COUNT).assertDoesNotExist()
    }

    @Test
    fun theCountLineShowsOnlyForASearchOrAFilter() {
        var state by androidx.compose.runtime.mutableStateOf(ContactListState(items = rows, total = 2, loading = false))
        set { ContactListScreen(state, null, showCompanies = false, offline = false, actions = ContactListActions()) }
        compose.onNodeWithTag(ContactsTags.COUNT).assertDoesNotExist()
        state = state.copy(filter = ContactFilter(query = "mia"), items = rows.take(1), total = 1)
        compose.onNodeWithTag(ContactsTags.COUNT).assertExists()
        state = state.copy(filter = ContactFilter(all = true), items = rows, total = 9)
        compose.onNodeWithText("2 of 9").assertExists()
    }

    @Test
    fun theCompanyLineNeverRepeatsTheName() {
        assertEquals("Northwind Audio", companyLine("Amina Cherif", "Northwind Audio"))
        assertEquals(null, companyLine("Northwind Audio", "northwind audio"))
        assertEquals(null, companyLine("Eva", "  "))
    }

    @Test
    fun thePortalPanelShowsOnlyWithItsScope() {
        val state = CompanyDetailState(company = ContactsFixtures.company("co1", "Halden Studio"), loading = false, portal = PortalState(ContactsFixtures.portalPeople))
        var can by androidx.compose.runtime.mutableStateOf(CompanyAbilities(write = true))
        set { CompanyDetailScreen(state, offline = false, can = can, actions = sh.liaison.mobile.contacts.CompanyDetailActions()) }
        compose.onNodeWithTag(ContactsTags.COMPANY_PORTAL).assertDoesNotExist()
        can = CompanyAbilities(write = true, portalAdmin = true)
        scrollTo(ContactsTags.portalPerson("pu1"))
        compose.onNodeWithTag(ContactsTags.portalPerson("pu1")).assertExists()
        compose.onNodeWithTag(ContactsTags.COMPANY_PORTAL_LOG).assertDoesNotExist()
    }

    @Test
    fun theClientPortalControlsAreTheWebs() {
        val asked = mutableListOf<String>()
        val people = ContactsFixtures.portalPeople
        val signedIn = people.first { it.lastSignInAt != null }
        var state by androidx.compose.runtime.mutableStateOf(
            CompanyDetailState(company = ContactsFixtures.company("co1", "Halden Studio"), loading = false, portal = PortalState(people, signInRequired = false)),
        )
        val actions = sh.liaison.mobile.contacts.CompanyDetailActions(
            onResetTotp = { asked += "reset:${it.userId}" },
            onRequireTotp = { asked += "require:$it" },
            onEndPortal = { asked += "end:$it" },
            onRestorePortal = { asked += "restore" },
        )
        set { CompanyDetailScreen(state, offline = false, can = CompanyAbilities(write = true, portalAdmin = true), actions = actions) }
        scrollTo(ContactsTags.portalResetTotp(signedIn.userId))
        compose.onNodeWithTag(ContactsTags.portalResetTotp(signedIn.userId)).performClick()
        scrollTo(ContactsTags.COMPANY_PORTAL_SIGN_IN)
        compose.onNodeWithText("Require it").performClick()
        scrollTo(ContactsTags.COMPANY_PORTAL_END)
        compose.onNodeWithTag(ContactsTags.COMPANY_PORTAL_END).performClick()
        // The dialog says what ending does before it is done.
        compose.onNodeWithText("Everyone of this company is signed out", substring = true).assertExists()
        compose.onNodeWithTag(ContactsTags.COMPANY_PORTAL_END_CONFIRM).performClick()
        assertEquals(listOf("reset:${signedIn.userId}", "require:true", "end:"), asked)
        // Ended: the one act left is to give access again.
        state = state.copy(company = ContactsFixtures.company("co1", "Halden Studio").copy(portalEndedAt = "2026-12-01T10:00:00Z"))
        scrollTo(ContactsTags.COMPANY_PORTAL_RESTORE)
        compose.onNodeWithTag(ContactsTags.COMPANY_PORTAL_RESTORE).performClick()
        assertEquals("restore", asked.last())
    }

    @Test
    fun thePortalInviteSheetTypesByTagAndSendsNameAndEmail() {
        var invited: Pair<String, String>? = null
        val state = CompanyDetailState(company = ContactsFixtures.company("co1", "Halden Studio"), loading = false, portal = PortalState(ContactsFixtures.portalPeople))
        val actions = sh.liaison.mobile.contacts.CompanyDetailActions(onInvite = { n, e -> invited = n to e })
        set { CompanyDetailScreen(state, offline = false, can = CompanyAbilities(write = true, portalAdmin = true), actions = actions) }
        scrollTo(ContactsTags.COMPANY_PORTAL_INVITE)
        compose.onNodeWithTag(ContactsTags.COMPANY_PORTAL_INVITE).performClick()
        compose.onNodeWithTag(ContactsTags.PORTAL_INVITE_SEND).assertIsNotEnabled()
        compose.onNodeWithTag(ContactsTags.PORTAL_INVITE_NAME).performTextInput("Mia Rossi")
        compose.onNodeWithTag(ContactsTags.PORTAL_INVITE_EMAIL).performTextInput("mia@example.com")
        compose.onNodeWithTag(ContactsTags.PORTAL_INVITE_SEND).assertIsEnabled().performClick()
        assertEquals("Mia Rossi" to "mia@example.com", invited)
    }

    @Test
    fun theDuplicatePanelMergesOrKeepsApartAndSaysWhatWillHappen() {
        val dup = sh.liaison.core.contacts.CompanyDuplicate("co2", "Halden", sh.liaison.core.contacts.DuplicateSignal.SAME_DOMAIN)
        var state by androidx.compose.runtime.mutableStateOf(CompanyDetailState(company = ContactsFixtures.company("co1", "Halden Studio"), loading = false, duplicates = listOf(dup)))
        var merged = 0
        var kept: sh.liaison.core.contacts.CompanyDuplicate? = null
        val actions = sh.liaison.mobile.contacts.CompanyDetailActions(onMergeDuplicate = { merged++ }, onKeepSeparate = { kept = it }, mergeKeeps = { "Halden Studio" })
        var can by androidx.compose.runtime.mutableStateOf(CompanyAbilities(write = false))
        set { CompanyDetailScreen(state, offline = false, can = can, actions = actions) }
        compose.onNodeWithTag(ContactsTags.COMPANY_DUPLICATE).assertExists()
        compose.onNodeWithText("Looks like the same company as Halden").assertExists()
        // Without the write scope: no merge, no keep apart, no Merge with… or Delete in the menu.
        compose.onNodeWithTag(ContactsTags.COMPANY_DUPLICATE_MERGE).assertDoesNotExist()
        compose.onNodeWithTag(ContactsTags.COMPANY_MENU).performClick()
        compose.onNodeWithTag(ContactsTags.COMPANY_SHARE).assertExists()
        compose.onNodeWithTag(ContactsTags.COMPANY_MERGE).assertDoesNotExist()
        compose.onNodeWithTag(ContactsTags.COMPANY_SHARE).performClick()
        can = CompanyAbilities(write = true)
        compose.onNodeWithText("Merge into Halden Studio").performClick()
        compose.onNodeWithTag(ContactsTags.COMPANY_DUPLICATE_KEEP).performClick()
        assertEquals(1, merged)
        assertEquals(dup, kept)
        val here = sh.liaison.core.contacts.MergeCandidate("co2", "Halden", null, false, 0, null)
        val keep = sh.liaison.core.contacts.MergeCandidate("co1", "Halden Studio", null, true, 3, null)
        state = state.copy(holding = here to keep)
        compose.onNodeWithTag(ContactsTags.COMPANY_MERGE_HOLDING).assertExists()
        compose.onNodeWithTag(ContactsTags.COMPANY_MERGE_UNDO).assertExists()
    }

    @Test
    fun mergeWithSearchesThenSaysWhatMovesBeforeMerging() {
        val hit = sh.liaison.core.contacts.MergeCandidate("co2", "Halden SA", "halden.example", false, 1, null)
        var confirmed: sh.liaison.core.contacts.MergeCandidate? = null
        set {
            sh.liaison.mobile.contacts.MergeCompanyScreen(
                company = ContactsFixtures.company("co1", "Halden Studio"),
                offline = false,
                busy = false,
                search = { q -> if (q.isBlank()) emptyList() else listOf(hit) },
                onBack = {},
                onConfirm = { confirmed = it },
            )
        }
        compose.onNodeWithTag(ContactsTags.MERGE_COMPANY_SEARCH).performTextInput("hal")
        compose.waitUntil(3_000) { compose.onAllNodesWithTag(ContactsTags.mergeCompanyHit("co2")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(ContactsTags.mergeCompanyHit("co2")).performClick()
        compose.onNodeWithText("Halden Studio goes into Halden SA", substring = true).assertExists()
        compose.onNodeWithTag(ContactsTags.MERGE_COMPANY_CONFIRM).performClick()
        assertEquals(hit, confirmed)
    }

    private fun page(step: SignStep, reachedEnd: Boolean) =
        SignPage("Acme", "Ada", OpenClientActionResponseOpenKind.SIGN, "Order form", "abcd1234", "2026-12-01T10:00:00.000Z", listOf("Total" to "1,200 EUR"), "m***@example.com", null, step = step, pages = listOf(1), reachedEnd = reachedEnd, words = "I sign the order form")

    @Test
    fun continueStaysOffUntilTheEndOfTheDocumentWasShown() {
        var state by androidx.compose.runtime.mutableStateOf<SignState>(SignState.Open(page(SignStep.READ, reachedEnd = false)))
        set { SignScreen(state, offline = false, actions = SignActions()) }
        scrollTo(SignTags.CONTINUE)
        compose.onNodeWithTag(SignTags.CONTINUE).assertIsNotEnabled()
        compose.onNodeWithTag(SignTags.WAIT).assertExists()
        state = SignState.Open(page(SignStep.READ, reachedEnd = true))
        compose.onNodeWithTag(SignTags.CONTINUE).assertIsEnabled()
    }

    @Test
    fun signingIsRefusedOfflineAndDeclineAsksFirst() {
        var declined: String? = "unset"
        var decided = 0
        set { SignScreen(SignState.Open(page(SignStep.SIGN, reachedEnd = true)), offline = true, actions = SignActions(onDecide = { _, _ -> decided++ }, onDecline = { declined = it })) }
        scrollTo(SignTags.DECIDE)
        compose.onNodeWithTag(SignTags.DECIDE).assertIsNotEnabled()
        scrollTo(SignTags.DECLINE)
        compose.onNodeWithTag(SignTags.DECLINE).performClick()
        scrollTo(SignTags.DECLINE_CONFIRM)
        compose.onNodeWithTag(SignTags.DECLINE_CONFIRM).assertIsNotEnabled()
        assertEquals(0, decided)
        assertEquals("unset", declined)
    }

    @Test
    fun theRefusalsAreSaidInWords() {
        set { SignScreen(SignState.Refused(sh.liaison.core.sign.SignRefusal.NOT_YOUR_TURN), offline = false, actions = SignActions()) }
        compose.onNodeWithText("This document waits for the signer before you. You can sign it after them.").assertExists()
    }

    @Test
    fun aClosedLinkOffersItsOneAction() {
        var asked = 0
        set { SignScreen(SignState.Closed(sh.liaison.core.sign.SignFrame("expired", "Ada", "Acme", "ask_sender")), offline = false, actions = SignActions(onFrameAction = { asked++ })) }
        compose.onNodeWithText("This link has ended").assertExists()
        compose.onNodeWithTag(SignTags.CLOSED_ACTION).performClick()
        assertEquals(1, asked)
        assertTrue(true)
    }
}

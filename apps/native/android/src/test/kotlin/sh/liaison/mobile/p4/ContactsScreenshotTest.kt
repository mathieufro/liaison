// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p4

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.contract.OpenClientActionResponseOpenKind
import sh.liaison.core.sign.SignFrame
import sh.liaison.core.sign.SignPage
import sh.liaison.core.sign.SignState
import sh.liaison.core.sign.SignStep
import sh.liaison.mobile.contacts.ActivityState
import sh.liaison.mobile.contacts.CompanyAbilities
import sh.liaison.mobile.contacts.CompanyDetailActions
import sh.liaison.mobile.contacts.CompanyDetailScreen
import sh.liaison.mobile.contacts.CompanyDetailState
import sh.liaison.mobile.contacts.CompanyListActions
import sh.liaison.mobile.contacts.CompanyListScreen
import sh.liaison.mobile.contacts.CompanyListState
import sh.liaison.mobile.contacts.ContactDetailActions
import sh.liaison.mobile.contacts.ContactDetailScreen
import sh.liaison.mobile.contacts.ContactDetailState
import sh.liaison.mobile.contacts.ContactListActions
import sh.liaison.mobile.contacts.ContactListScreen
import sh.liaison.mobile.contacts.ContactListState
import sh.liaison.mobile.contacts.ContactsTags
import sh.liaison.mobile.contacts.PortalState
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shell.LocalToday
import sh.liaison.mobile.shell.LocalZone
import sh.liaison.mobile.shell.NotOnMobileYetScreen
import sh.liaison.mobile.sign.SignActions
import sh.liaison.mobile.sign.SignScreen
import sh.liaison.mobile.sign.SignTags
import sh.liaison.mobile.ui.AppIcons

/**
 * The P4 contacts, companies, Read and sign and detail-target screens, light/dark at font
 * scale 1.0 and 2.0, with the kit's semantics contract. Times pinned to UTC and a fixed
 * day. Goldens: src/test/screenshots/p4c_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class ContactsScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }

        val TODAY: java.time.LocalDate = java.time.LocalDate.of(2026, 11, 29)
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalToday provides TODAY, LocalZone provides java.time.ZoneOffset.UTC) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p4c_${name}_${variant.id}.png")
    }

    private val rows = listOf(
        ContactsFixtures.contact("c1", "Mia Rossi", "mia@halden.example", "Halden Studio", "+33 1 23 45 67 89"),
        ContactsFixtures.contact("c2", "Jon Berg", "jon@halden.example", "Halden Studio"),
        ContactsFixtures.contact("c3", null, "noreply@shop.example", automated = true),
    )

    @Test
    fun contactList() = shot("contactList", ContactsTags.LIST) {
        ContactListScreen(ContactListState(items = rows, total = 3, loading = false), ContactsFixtures.groups, showCompanies = true, offline = false, actions = ContactListActions())
    }

    @Test
    fun contactListFailedOffline() = shot("contactListFailed", ContactsTags.FAILED) {
        ContactListScreen(ContactListState(loading = false, failed = true), null, showCompanies = false, offline = true, actions = ContactListActions())
    }

    @Test
    fun contactDetail() = shot("contactDetail", ContactsTags.DETAIL) {
        ContactDetailScreen(
            ContactDetailState(
                contact = ContactsFixtures.detail("c1", "Mia Rossi", "mia@halden.example", "Halden Studio", "co1", basis = "customer", phone = "+33 1 23 45 67 89"),
                loading = false,
                addresses = listOf(ContactsFixtures.address("a1", verified = true), ContactsFixtures.address("a2", stale = true)),
                canEditAddresses = true,
                activity = ActivityState(ContactsFixtures.activity.items, emptyList(), "2026-11-20T09:00:00Z", loading = false),
            ),
            offline = false,
            canWrite = true,
            actions = ContactDetailActions(),
        )
    }

    @Test
    fun companyList() = shot("companyList", ContactsTags.COMPANIES) {
        CompanyListScreen(
            CompanyListState(items = listOf(ContactsFixtures.company("co1", "Halden Studio"), ContactsFixtures.company("co2", "Nordlys Audio", people = 1, deal = false)), total = 2, loading = false),
            canCreate = true,
            offline = false,
            actions = CompanyListActions(),
            // As it shows in the app: the Companies side of the Contacts scope.
            onPeople = {},
        )
    }

    @Test
    fun companyDetail() = shot("companyDetail", ContactsTags.COMPANY) {
        CompanyDetailScreen(
            CompanyDetailState(
                company = ContactsFixtures.company("co1", "Halden Studio"),
                loading = false,
                mainContact = ContactsFixtures.detail("c1", "Mia Rossi", "mia@halden.example"),
                portal = PortalState(ContactsFixtures.portalPeople),
            ),
            offline = false,
            can = CompanyAbilities(write = true, portalAdmin = true),
            actions = CompanyDetailActions(),
        )
    }

    private val page = SignPage(
        org = "Acme",
        senderName = "Ada Lovelace",
        kind = OpenClientActionResponseOpenKind.SIGN,
        title = "Order form 2026-118",
        ref = "abcd1234",
        validUntil = "2026-12-06T10:00:00Z",
        summary = listOf("Total" to "1,200 EUR", "Delivery" to "December 2026"),
        maskedEmail = "m***@halden.example",
        phrase = null,
        pages = listOf(1, 2),
    )

    @Test
    fun signRead() = shot("signRead", ContactsTags.SIGN) { SignScreen(SignState.Open(page), offline = false, actions = SignActions()) }

    @Test
    fun signIdentity() = shot("signIdentity", SignTags.CODE) {
        SignScreen(SignState.Open(page.copy(step = SignStep.IDENTITY, reachedEnd = true, codeSentTo = "m***@halden.example")), offline = false, actions = SignActions())
    }

    @Test
    fun signClosed() = shot("signClosed", SignTags.CLOSED) {
        SignScreen(SignState.Closed(SignFrame("replaced", "Ada Lovelace", "Acme", "resend_link")), offline = false, actions = SignActions())
    }

    @Test
    fun detailTarget() = shot("detailTarget", ContactsTags.DETAIL_TARGET) {
        NotOnMobileYetScreen(
            title = androidx.compose.ui.res.stringResource(sh.liaison.mobile.R.string.native_shell_destinationTitle),
            offline = false,
            testTag = ContactsTags.DETAIL_TARGET,
            icon = AppIcons.Home,
            onBack = {},
            onOpenInBrowser = {},
        )
    }
}

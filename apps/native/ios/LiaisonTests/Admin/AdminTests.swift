// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P5 T5.6 Admin on iOS: the screen models over the core on the stand-in server (sections by
/// scope, paging to the last person, keyed invite and role, toggles ending in the last choice,
/// the deactivation's question and refusals in the server's words, offline writes refused,
/// org export keyed, imports undone, rules) and the core's admin links as app destinations.
@MainActor
final class AdminTests: XCTestCase {
    private var offline = false

    private func session(_ configure: (StubAdminService) -> Void = { _ in }) -> (AdminSession, StubAdminService) {
        let service = StubAdminService()
        service.member = false
        configure(service)
        return (AdminSession(service: service) { [unowned self] in self.offline }, service)
    }

    override func setUp() {
        super.setUp()
        offline = false
    }

    // ---- sections and links -----------------------------------------------------------------

    func testSectionsFollowTheScopesInWebOrderAndNoneForAMember() async {
        let (s, service) = session()
        let ids = SwiftAdmin.shared.sections(scopes: await s.service.scopes()).map(\.id)
        XCTAssertEqual(ids, ["usage", "org", "documents", "users", "roles", "system"])
        service.member = true
        let memberScopes = await s.service.scopes()
        XCTAssertTrue(SwiftAdmin.shared.sections(scopes: memberScopes).isEmpty, "a member sees no Workspace admin")
    }

    func testAdminLinksOpenUnderYouWithTheSectionThenTheItem() {
        let acme = ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true)
        guard case .open(_, let tab, let path, _) = CoreRouting.route(link: "https://acme.liaison.sh/settings/admin/users/u1", current: acme, signedIn: [acme]) else {
            return XCTFail("not routed")
        }
        XCTAssertEqual(tab, .you)
        XCTAssertEqual(path.last, .admin(section: "users", itemId: "u1"))
        XCTAssertTrue(path.contains(.admin(section: "users", itemId: nil)), "back goes to the list")
        guard case .open(_, let tab2, let path2, _) = CoreRouting.route(link: "https://acme.liaison.sh/settings/usage", current: acme, signedIn: [acme]) else {
            return XCTFail("not routed")
        }
        XCTAssertEqual(tab2, .you)
        XCTAssertEqual(path2.last, .admin(section: "usage", itemId: nil))
    }

    // ---- people -----------------------------------------------------------------------------

    func testPeoplePageToTheLastPersonAndSayHowManyAreLeft() async {
        let (s, _) = session { $0.extraPeople = 1_200 }
        let model = PeopleModel(session: s)
        await model.start()
        XCTAssertEqual(model.page.value?.rows.count, 100)
        XCTAssertEqual(model.page.value?.hasMore, true, "never presented as complete")
        var guardRail = 0
        while model.page.value?.hasMore == true && guardRail < 20 {
            await model.loadMore()
            guardRail += 1
        }
        XCTAssertEqual(model.page.value?.rows.count, 1_203, "the last of 1,200 extra people is reached")
        XCTAssertEqual(model.page.value?.rows.last?.name, "Person 1199")
        XCTAssertEqual(model.importedCount, 1)
        await model.setView(.imported)
        XCTAssertEqual(model.page.value?.rows.map(\.name), ["Old Author"])
    }

    func testSearchMatchesNameOrEmailWithoutAccents() async {
        let (s, _) = session()
        let model = PeopleModel(session: s)
        await model.start()
        model.query = "lovélace"
        XCTAssertEqual(model.rows.map(\.name), ["Ada Lovelace"])
        model.query = "bob@"
        XCTAssertEqual(model.rows.map(\.name), ["Bob Martin"])
    }

    func testAFailedListIsNotEmpty() async {
        let (s, service) = session { $0.offlineReads = true }
        let model = PeopleModel(session: s)
        await model.start()
        XCTAssertNil(model.page.value)
        XCTAssertEqual(model.page.problem, .offline)
        service.offlineReads = false
        await model.reload()
        XCTAssertNotNil(model.page.value)
    }

    // ---- invite -----------------------------------------------------------------------------

    func testInviteChecksTheFormThenSendsOnceAndTellsWho() async {
        let (s, service) = session()
        let model = InviteModel(session: s)
        await model.start()
        let sentNothing = await model.send()
        XCTAssertFalse(sentNothing)
        XCTAssertEqual(model.problem, .key("kernel.settingsUi.pleaseEnterAnEmailAddress"))
        model.email = "new@example.com"
        _ = await model.send()
        XCTAssertEqual(model.problem, .key("kernel.settingsUi.pleaseSelectARole"))
        model.roleId = AdminFixtures.memberRole
        let sent = await model.send()
        XCTAssertTrue(sent)
        XCTAssertEqual(Array(service.invites.values), ["new@example.com"])
        XCTAssertEqual(s.notice?.text, String(format: String(localized: "kernel.settingsUi.inviteSent"), "new@example.com"))
    }

    func testARetriedInviteAfterALostAnswerReusesItsKey() async {
        let (s, service) = session()
        let model = InviteModel(session: s)
        model.email = "new@example.com"
        model.roleId = AdminFixtures.memberRole
        service.failNext = .offline
        _ = await model.send()
        XCTAssertTrue(service.invites.isEmpty)
        _ = await model.send()
        // The first answer was lost: the retry carries the same key (the server runs it once).
        XCTAssertEqual(service.invites.count, 1)
        let keys = service.calls.filter { $0.hasPrefix("invite:") }
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(Set(keys).count, 1)
    }

    func testAnExistingMemberOffersTheirPageAndAnOutrankedRoleIsRefused() async {
        let (s, service) = session()
        let model = InviteModel(session: s)
        model.email = "ada@example.com"
        model.roleId = AdminFixtures.memberRole
        _ = await model.send()
        XCTAssertEqual(model.problem, .exists(message: "A user with this email already exists", userId: AdminFixtures.ada))
        service.member = true
        model.email = "x@example.com"
        model.roleId = AdminFixtures.adminRole
        _ = await model.send()
        XCTAssertEqual(model.problem, .key("kernel.settingsUi.youCanTAssignARole"))
    }

    func testOfflineWritesAreRefusedAtOnce() async {
        let (s, service) = session()
        let model = InviteModel(session: s)
        model.email = "new@example.com"
        model.roleId = AdminFixtures.memberRole
        offline = true
        let sent = await model.send()
        XCTAssertFalse(sent)
        XCTAssertFalse(service.calls.contains { $0.hasPrefix("invite:") })
        XCTAssertEqual(s.notice?.text, String(localized: "native.admin.offlineWrite"))
    }

    // ---- one person -------------------------------------------------------------------------

    func testQuickRoleTogglesEndInTheLastChoice() async {
        let (s, service) = session()
        let model = PersonModel(session: s, userId: AdminFixtures.ada)
        await model.start()
        service.slowWrites = true
        let on = "setRole:\(AdminFixtures.salesRole):true"
        // On, then Off and On again while the first write is still out: one write, ending On.
        let first = Task { await model.setRole(AdminFixtures.salesRole, true) }
        while !service.calls.contains(on) { await Task.yield() }
        await model.setRole(AdminFixtures.salesRole, false)
        let sales = model.roles.first { $0.id == AdminFixtures.salesRole }!
        XCTAssertFalse(model.held(role: sales), "the switch shows the last tap at once")
        await model.setRole(AdminFixtures.salesRole, true)
        await first.value
        XCTAssertTrue(model.held(role: sales))
        XCTAssertTrue(service.people.first { $0.id == AdminFixtures.ada }!.roles.contains(AdminFixtures.salesRole))
        XCTAssertEqual(service.calls.filter { $0.hasPrefix("setRole:\(AdminFixtures.salesRole)") }, [on])
        XCTAssertTrue(model.wishes.isEmpty)
    }

    func testInheritedScopesSayWhereFromAndDirectOnesToggle() async {
        let (s, service) = session()
        let model = PersonModel(session: s, userId: AdminFixtures.ada)
        await model.start()
        let scopes = SwiftAdmin.shared.effectiveScopes(user: model.person.value!)
        let tickets = scopes.first { $0.scope == "tickets:read" }!
        XCTAssertFalse(tickets.direct)
        XCTAssertEqual(tickets.viaRoles, ["Member"])
        let mail = scopes.first { $0.scope == "mail:read" }!
        XCTAssertTrue(model.shown(scope: mail))
        await model.setScope("mail:read", false)
        XCTAssertFalse(service.people.first { $0.id == AdminFixtures.ada }!.scopes.contains("mail:read"))
    }

    func testDeactivateAsksWhoTakesOverThenDoes() async {
        let (s, service) = session()
        let model = PersonModel(session: s, userId: AdminFixtures.ada)
        await model.start()
        await model.deactivate(nil)
        XCTAssertEqual(model.accountsQuestion?.companies, 2)
        XCTAssertEqual(service.people.first { $0.id == AdminFixtures.ada }!.status, "active")
        await model.deactivate(SwiftAdminCalls.shared.accountsToNobody())
        XCTAssertNil(model.accountsQuestion)
        XCTAssertEqual(service.people.first { $0.id == AdminFixtures.ada }!.status, "deactivated")
        XCTAssertEqual(model.person.value?.status, .deactivated)
        XCTAssertEqual(s.notice?.text, String(localized: "kernel.settingsUi.userDeactivated"))
    }

    func testTheLastAdminRefusalIsShownInTheServersWords() async {
        let (s, _) = session()
        let model = PersonModel(session: s, userId: AdminFixtures.me)
        await model.start()
        await model.deactivate(nil)
        XCTAssertEqual(s.notice?.text, "You cannot deactivate the last admin.")
    }

    func testAnImportedAuthorCannotBeReactivatedButLinks() async {
        let (s, service) = session()
        let model = PersonModel(session: s, userId: AdminFixtures.imported)
        await model.start()
        await model.reactivate()
        XCTAssertEqual(s.notice?.text, String(localized: "kernel.settingsUi.importedUserCannotBeReactivated"))
        model.startMerge()
        await model.pickMergeTarget(id: AdminFixtures.ada, name: "Ada Lovelace")
        XCTAssertEqual(model.merge?.preview?.counts.messagesAuthored, 12)
        let done = await model.confirmMerge()
        XCTAssertTrue(done)
        XCTAssertFalse(service.people.contains { $0.id == AdminFixtures.imported })
    }

    func testHiddenAppsSaveTheWholeList() async {
        let (s, service) = session()
        let model = PersonModel(session: s, userId: AdminFixtures.ada)
        await model.start()
        XCTAssertEqual(model.apps, ["calendar", "mail", "tickets"])
        await model.setHidden("mail", hidden: true)
        XCTAssertEqual(service.hidden[AdminFixtures.ada], ["mail"])
        await model.setHidden("mail", hidden: false)
        XCTAssertEqual(model.hiddenApps, [])
    }

    // ---- roles ------------------------------------------------------------------------------

    func testANewRoleIsCreatedOncePerPress() async {
        let (s, service) = session()
        let model = NewRoleModel(session: s)
        let none = await model.create()
        XCTAssertNil(none)
        XCTAssertTrue(model.missingName)
        model.name = "Support"
        let id = await model.create()
        XCTAssertNotNil(id)
        XCTAssertEqual(service.roleList.filter { $0.name == "Support" }.count, 1)
    }

    func testCapabilityTogglesEndInTheLastChoiceAndGroupsFollowTheWeb() async {
        let (s, service) = session()
        let model = RoleModel(session: s, roleId: AdminFixtures.salesRole)
        await model.start()
        XCTAssertEqual(model.groups.map(\.app), ["kernel", "mail", "tickets"])
        XCTAssertEqual(model.groups.last?.wildcard?.scope, "tickets", "the app's own scope is its Full access")
        service.slowWrites = true
        // On, then Off while On is still being sent: both go, in order, ending Off.
        let first = Task { await model.setScope("mail:read", true) }
        while !service.calls.contains("setRoleScope:mail:read:true") { await Task.yield() }
        await model.setScope("mail:read", false)
        await first.value
        XCTAssertEqual(service.calls.filter { $0.hasPrefix("setRoleScope:mail:read") }, ["setRoleScope:mail:read:true", "setRoleScope:mail:read:false"])
        XCTAssertFalse(model.shown("mail:read"))
        XCTAssertFalse(service.roleList.first { $0.id == AdminFixtures.salesRole }!.scopes.contains("mail:read"))
    }

    func testDeletingARoleWithMembersShowsTheServersWordsAndAnEmptyOneGoes() async {
        let (s, service) = session()
        let member = RoleModel(session: s, roleId: AdminFixtures.memberRole)
        await member.start()
        let refused = await member.delete()
        XCTAssertFalse(refused)
        XCTAssertEqual(s.notice?.text, "Cannot delete a role with active members. Remove them first.")
        let sales = RoleModel(session: s, roleId: AdminFixtures.salesRole)
        await sales.start()
        let deleted = await sales.delete()
        XCTAssertTrue(deleted)
        XCTAssertFalse(service.roleList.contains { $0.id == AdminFixtures.salesRole })
    }

    // ---- organization -----------------------------------------------------------------------

    func testOrgSavesItsFieldsAndRefusesABadZone() async {
        let (s, service) = session()
        let model = OrgModel(session: s)
        await model.start()
        XCTAssertEqual(model.name, "Resonant Audio Labs")
        model.timezone = "Mars/Olympus"
        await model.save()
        XCTAssertEqual(s.notice?.text, String(localized: "kernel.settingsUi.invalidTimezone"))
        XCTAssertFalse(service.calls.contains("saveOrg"))
        model.timezone = "Europe/Paris"
        model.name = "Resonant Labs"
        await model.save()
        XCTAssertEqual(model.org.value?.name, "Resonant Labs")
    }

    func testARetriedExportStartMakesOneExport() async {
        let (s, service) = session()
        let model = OrgModel(session: s)
        await model.start()
        let before = model.exports.value?.count ?? 0
        service.failNext = .offline
        await model.startExport()
        await model.startExport()
        XCTAssertEqual(model.exports.value?.count, before + 1)
        XCTAssertTrue(model.exports.value?.first?.canDownload == true)
        let url = await model.download(model.exports.value!.first!)
        XCTAssertNotNil(url)
        model.stop()
    }

    func testUndoAnImportSaysWhatWasUndone() async {
        let (s, _) = session()
        let model = OrgModel(session: s)
        await model.start()
        XCTAssertTrue(model.rights.undoImports)
        let run = model.imports.value!.first!
        XCTAssertTrue(run.undoable)
        await model.undo(run)
        XCTAssertEqual(s.notice?.text, String(format: String(localized: "kernel.imports.card.undone"), "42", "0"))
        XCTAssertEqual(model.imports.value?.first?.statusKey, "kernel.imports.status.undone")
        model.stop()
    }

    func testNewImportUploadsPreviewsThenStartsOnce() async {
        let (s, service) = session()
        let model = NewImportModel(session: s)
        await model.start()
        model.transformId = AdminFixtures.transform
        XCTAssertTrue(model.needsFile)
        XCTAssertFalse(model.canPreview)
        await model.upload(AdminPickedFile(path: "/dev/null", name: "contacts.csv", size: 10, mimeType: "text/csv"))
        XCTAssertTrue(model.canPreview)
        await model.makePreview()
        XCTAssertEqual(model.preview?.counts["contact"]?.created, 42)
        let started = await model.startImport()
        XCTAssertTrue(started)
        XCTAssertEqual(service.calls.filter { $0.hasPrefix("startImport:") }.count, 1)
    }

    // ---- usage, system, documents -----------------------------------------------------------

    func testUsageShowsTheCreditsCardAndTransactionsToTheEnd() async {
        let (s, _) = session()
        let model = UsageModel(session: s)
        await model.start()
        let card = SwiftAdmin.shared.credits(b: model.balance.value!, nowMs: adminNowMs())
        XCTAssertEqual(card?.total, "8,400")
        XCTAssertEqual(UsageChart.shared.bars(usage: model.activity.value!).count, 4)
        XCTAssertEqual(model.transactions.value?.rows.count, 3)
        await model.loadMore()
        XCTAssertEqual(model.transactions.value?.rows.count, 6)
        XCTAssertEqual(model.transactions.value?.hasMore, false)
    }

    func testSystemTurnsUpdateChecksOff() async {
        let (s, _) = session()
        let model = SystemModel(session: s)
        await model.start()
        XCTAssertEqual(model.version.value?.updateAvailable, true)
        await model.setUpdateChecks(false)
        XCTAssertEqual(model.updateChecks, false)
        XCTAssertEqual(s.notice?.text, String(localized: "kernel.settingsUi.updateChecksDisabled"))
    }

    func testRulesAreCreatedEditedAndDeleted() async {
        let (s, service) = session()
        let model = TemplateModel(session: s, templateId: AdminFixtures.template)
        await model.start()
        XCTAssertEqual(model.rules.value?.map(\.name), ["EU orders"])
        let words = SwiftAdmin.shared.ruleWords(rule: model.rules.value![0]).map(\.key)
        XCTAssertEqual(words, ["kernel.documentsUi.ruleWhenCountry"])
        model.edit(nil)
        await model.saveRule()
        XCTAssertEqual(s.notice?.text, String(localized: "native.admin.nameRequired"))
        model.editing?.name = "US orders"
        await model.saveRule()
        XCTAssertNil(model.editing)
        XCTAssertEqual(model.rules.value?.count, 2)
        await model.deleteRule(model.rules.value![0])
        XCTAssertEqual(service.rules.map(\.name), ["US orders"])
        let pdf = await model.preview()
        XCTAssertEqual(pdf?.pathExtension, "pdf")
        let archived = await model.archive()
        XCTAssertTrue(archived)
    }
}

// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The declarative settings renderer's rules, on the real manifest sections (SettingsFixtures)
/// and a stand-in server: schema reading, visibility by admin scope, save states, the unit
/// Save bar, the list's staged edits with reveal-once, the tree's moves and payload, the two
/// tickets blocks, and Idempotency-Keys kept across a lost answer.
@MainActor
final class AppSettingsTests: XCTestCase {
    // ---- schema ----------------------------------------------------------------------

    func testTheFourteenP4SectionsParseWithTheirBlocks() {
        let ids = ["tickets", "mail", "calendar", "projects"].flatMap { app in
            StubAppSettingsService.sections(app: app).map { "\(app):\($0.id)" }
        }
        XCTAssertEqual(Set(ids), [
            "tickets:signature", "tickets:inboxes", "tickets:categories", "tickets:response-times", "tickets:id-segments",
            "tickets:api-keys", "mail:accounts", "mail:providers", "mail:google-client", "calendar:accounts", "calendar:away",
            "projects:ci", "projects:labels", "projects:time",
        ])
        let response = StubAppSettingsService.sections(app: "tickets").first { $0.id == "response-times" }!
        let types = response.blocks.compactMap { b -> SettingsFieldType? in if case .field(let f) = b { f.type } else { nil } }
        XCTAssertEqual(Set(types), [.duration, .select, .schedule, .dates, .text, .textarea, .toggle])
        for block in StubAppSettingsService.sections(app: "tickets").flatMap(\.blocks) {
            if case .unsupported(let kind, _) = block { XCTFail("tickets block \(kind) unsupported") }
        }
    }

    func testAnUnknownBlockOrFieldTypeIsNeverGuessed() {
        let json = JSONValue.parse(#"""
        {"sections":[{"id":"x","title":"X","scope":"user","blocks":[
          {"block":"map","fallback":{"text":"Pick a place on the web.","href":"/settings/apps/x"}},
          {"block":"field","key":"color","type":"color","label":"Colour"},
          {"block":"chart","fallback":{"text":"Bad link","href":"//evil.example"}},
          {"block":"custom","component":"MailAccounts","reason":"rich"}]}]}
        """#)!
        let blocks = SettingsMapping.page(app: "x", json: json).first!.blocks
        XCTAssertEqual(blocks[0], .unsupported(kind: "block:map", fallback: SettingsFallback(text: "Pick a place on the web.", href: "/settings/apps/x")))
        XCTAssertEqual(blocks[1], .unsupported(kind: "field:color", fallback: nil))
        XCTAssertEqual(blocks[2], .unsupported(kind: "block:chart", fallback: SettingsFallback(text: "Bad link", href: nil)),
                       "a fallback link naming a host is dropped")
        XCTAssertEqual(blocks[3], .custom(component: "MailAccounts", fallback: nil), "a web screen without a native one opens in the browser")
    }

    func testAConnectionsSecretsBlockOpensItsWebSectionInsteadOfAskingForAnUpdate() {
        let json = JSONValue.parse(#"""
        {"sections":[{"id":"webhook","title":"Webhook","scope":"org","blocks":[
          {"block":"appSecrets","connection":"acme-pay"},
          {"block":"appSecrets","connection":"acme-pay","fallback":{"text":"Set the secret on the web.","href":"/settings/apps/acme-pay"}}]}]}
        """#)!
        let blocks = SettingsMapping.page(app: "acme-pay", json: json).first!.blocks
        XCTAssertEqual(blocks[0], .appSecrets(connection: "acme-pay", fallback: nil),
                       "a block every server sends is never shown as one that needs a newer app")
        XCTAssertEqual(blocks[1], .appSecrets(connection: "acme-pay", fallback: SettingsFallback(text: "Set the secret on the web.", href: "/settings/apps/acme-pay")))
    }

    func testOrgSectionsShowOnlyWithTheirAdminScope() async throws {
        let stub = StubAppSettingsService()
        stub.scopes = ["tickets:tickets:read"]
        let member = try await stub.page(app: "tickets", addOn: false)
        XCTAssertEqual(member.map(\.id), ["signature"])
        stub.scopes = ["tickets:categories:admin"]
        let admin = try await stub.page(app: "tickets", addOn: false)
        XCTAssertEqual(admin.map(\.id), ["signature", "categories"])
    }

    func testProjectsTimeSavesAsOneUnit() {
        let time = StubAppSettingsService.sections(app: "projects").first { $0.id == "time" }!
        XCTAssertEqual(time.unitSetTool, "time_settings_set")
        let response = StubAppSettingsService.sections(app: "tickets").first { $0.id == "response-times" }!
        XCTAssertNil(response.unitSetTool, "one tool field among settings fields saves alone")
    }

    // ---- fields and the page ---------------------------------------------------------

    private func page(_ app: String, _ stub: StubAppSettingsService = StubAppSettingsService()) async -> (AppSettingsPageModel, StubAppSettingsService) {
        let model = AppSettingsPageModel(app: app, service: stub)
        await model.load()
        return (model, stub)
    }

    private func field(_ section: SettingsSection, _ key: String) -> SettingsField {
        for case .field(let f) in section.blocks where f.key == key { return f }
        fatalError("no field \(key)")
    }

    private func settle(_ model: AppSettingsPageModel) async {
        for _ in 0..<20 { await Task.yield(); try? await Task.sleep(for: .milliseconds(5)) }
    }

    func testAFieldSavesThenSaysSaved() async {
        let (model, stub) = await page("tickets")
        let sig = model.sections.first { $0.id == "signature" }!
        let f = field(sig, "signature.text")
        XCTAssertEqual(model.value(sig, f), .string("Ana, support team"))
        model.commit(sig, f, .string("Ana"))
        XCTAssertEqual(model.state(sig, f), .saving)
        await settle(model)
        XCTAssertEqual(model.state(sig, f), .saved)
        XCTAssertEqual(stub.saves.last?.path, "signature.text")
        XCTAssertEqual(model.value(sig, f), .string("Ana"))
    }

    func testAGatedSaveWaitsForApprovalAndARefusalOffersRetry() async {
        let stub = StubAppSettingsService()
        stub.gated = ["save:signature.text"]
        let (model, _) = await page("tickets", stub)
        let sig = model.sections.first { $0.id == "signature" }!
        let f = field(sig, "signature.text")
        model.commit(sig, f, .string("New"))
        await settle(model)
        XCTAssertEqual(model.state(sig, f), .pending)
        XCTAssertEqual(model.value(sig, f), .string("Ana, support team"), "a parked change is not shown as saved")

        stub.gated = []
        stub.failing["save:signature.text"] = SettingsFailure(status: 422, code: "invalid_field", message: "Too long")
        model.commit(sig, f, .string("Other"))
        await settle(model)
        XCTAssertEqual(model.state(sig, f), .failed("Too long"))
        stub.failing = [:]
        model.retry(sig, f)
        await settle(model)
        XCTAssertEqual(model.state(sig, f), .saved)
        XCTAssertEqual(stub.saves.last?.value, .string("Other"), "Retry sends what failed")
    }

    func testOfflineRefusesAWriteWithoutQueueingIt() async {
        let (model, stub) = await page("tickets")
        model.isOffline = true
        let sig = model.sections.first { $0.id == "signature" }!
        model.commit(sig, field(sig, "signature.text"), .string("x"))
        await settle(model)
        XCTAssertEqual(stub.saves.count, 0)
        guard case .failed? = model.state(sig, field(sig, "signature.text")) else { return XCTFail("not refused") }
    }

    func testValidationRefusesABadAccentColourBeforeSaving() async {
        let (model, stub) = await page("tickets")
        let rt = model.sections.first { $0.id == "response-times" }!
        let accent = field(rt, "emailTemplate.accentColor")
        model.commit(rt, accent, .string("blue"))
        XCTAssertEqual(model.state(rt, accent), .failed(String(localized: "native.appSettings.problemPattern")))
        XCTAssertTrue(stub.saves.isEmpty)
        model.commit(rt, accent, .string("#2563eb"))
        await settle(model)
        XCTAssertEqual(model.state(rt, accent), .saved)
    }

    func testAUnitSectionStagesThenSavesItsChangesOnce() async {
        let (model, stub) = await page("projects")
        let time = model.sections.first { $0.id == "time" }!
        let hours = field(time, "hoursPerDay")
        model.commit(time, hours, .number(7))
        XCTAssertEqual(model.unsavedCount(time), 1)
        XCTAssertTrue(stub.saves.isEmpty, "staged, not saved")
        XCTAssertTrue(model.hasUnsaved)
        model.saveUnit(time)
        await settle(model)
        XCTAssertEqual(stub.saves.count, 1)
        XCTAssertEqual(stub.saves[0].value["hoursPerDay"], .number(7))
        XCTAssertNil(stub.saves[0].value.object?["daysOffCalendarId"], "only the changed field goes; the server merges it into the object")
        XCTAssertEqual(model.unitState[time.id], .saved)
        XCTAssertEqual(model.unsavedCount(time), 0)
        model.commit(time, hours, .number(30))
        XCTAssertEqual(model.state(time, hours), .failed(String(format: String(localized: "native.appSettings.problemTooLarge"), "24")))
    }

    func testAMemberSeesOnlyTheirOwnSection() async {
        let stub = StubAppSettingsService()
        stub.scopes = ["tickets:tickets:read"]
        let (model, _) = await page("tickets", stub)
        XCTAssertEqual(model.sections.map(\.id), ["signature"])
    }

    // ---- list ------------------------------------------------------------------------

    private func apiKeysBlock() -> SettingsListBlock {
        let s = StubAppSettingsService.sections(app: "tickets").first { $0.id == "api-keys" }!
        for case .list(let l) in s.blocks { return l }
        fatalError()
    }

    func testANewApiKeyIsRevealedOnceAfterSave() async {
        let stub = StubAppSettingsService()
        let list = SettingsListModel(app: "tickets", block: apiKeysBlock(), service: stub, isOffline: { false })
        await list.load()
        XCTAssertEqual(list.rows.count, 2)
        XCTAssertEqual(list.cell(list.rows[1], list.block.columns[3]), String(localized: "kernel.settingsPage.never"))
        list.stageCreate(["label": .string("Shop")])
        XCTAssertEqual(list.changeCount, 1)
        XCTAssertFalse(stub.calls.contains { $0.tool == "apiKeys.create" }, "staged until Save")
        await list.save()
        XCTAssertEqual(list.revealed, ["LSK7QW2MX4PZ9TR3VB8N"])
        XCTAssertEqual(list.changeCount, 0)
        XCTAssertEqual(stub.calls.first { $0.tool == "apiKeys.create" }?.write, true, "a create is a write: it carries a kept request key")
        list.dismissReveal()
        XCTAssertTrue(list.revealed.isEmpty, "the key is not kept")
    }

    func testALostAnswerKeepsTheRowStagedForRetry() async {
        let stub = StubAppSettingsService()
        stub.failing["apiKeys.create"] = .offline
        let list = SettingsListModel(app: "tickets", block: apiKeysBlock(), service: stub, isOffline: { false })
        await list.load()
        list.stageCreate(["label": .string("Shop")])
        await list.save()
        XCTAssertEqual(list.creates.count, 1, "still staged")
        XCTAssertNotNil(list.creates[0].error)
        stub.failing = [:]
        await list.save()
        XCTAssertTrue(list.creates.isEmpty)
        XCTAssertEqual(stub.calls.filter { $0.tool == "apiKeys.create" }.map(\.write), [true, true])
    }

    func testARevokeIsStagedThenGatedSaysWaiting() async {
        let stub = StubAppSettingsService()
        stub.gated = ["apiKeys.revoke"]
        let list = SettingsListModel(app: "tickets", block: apiKeysBlock(), service: stub, isOffline: { false })
        await list.load()
        list.stageRemoval("k1")
        XCTAssertEqual(list.changeCount, 1)
        list.undo(rowId: "k1")
        XCTAssertEqual(list.changeCount, 0)
        list.stageRemoval("k1")
        await list.save()
        XCTAssertTrue(list.pending)
        XCTAssertEqual(stub.calls.last { $0.tool == "apiKeys.revoke" }?.params["id"], .string("k1"))
    }

    // ---- tree ------------------------------------------------------------------------

    private func categories(_ stub: StubAppSettingsService) async -> SettingsTreeModel {
        let s = StubAppSettingsService.sections(app: "tickets").first { $0.id == "categories" }!
        guard case .tree(let t) = s.blocks[0] else { fatalError() }
        let m = SettingsTreeModel(app: "tickets", block: t, service: stub, isOffline: { false })
        await m.load()
        return m
    }

    func testTreeMovesStayWithinTwoLevelsAndSaveOnePayload() async throws {
        let stub = StubAppSettingsService()
        let tree = await categories(stub)
        XCTAssertEqual(tree.rows.map(\.node.name), ["Orders", "Shipping delay", "Wrong item", "Returns", "Warranty"])
        // A group with children cannot go under another node (that would be three levels).
        XCTAssertTrue(tree.moveTargets("c1").isEmpty)
        XCTAssertFalse(tree.canAddInside("c2"), "no third level")
        XCTAssertEqual(tree.moveTargets("c2").map(\.parentKey), [nil, "c4", "c5"])
        tree.move("c2", to: "c4")
        tree.rename("c5", "Warranty claims")
        tree.add("Damaged", inside: "c1")
        tree.archive("c3")
        XCTAssertEqual(tree.changeCount, 4)
        await tree.save()
        let call = try XCTUnwrap(stub.calls.last { $0.tool == "categories.reorder" })
        XCTAssertEqual(call.params["baseVersion"], .string("v7"))
        let nodes = try XCTUnwrap(call.params["nodes"]?.array)
        XCTAssertTrue(nodes.contains { $0["id"] == .string("c2") && $0["parentId"] == .string("c4") })
        XCTAssertTrue(nodes.contains { $0["tempId"] != nil && $0["parentId"] == .string("c1") && $0["name"] == .string("Damaged") })
        XCTAssertTrue(nodes.contains { $0["id"] == .string("c3") && $0["archived"] == .bool(true) })
        XCTAssertTrue(call.write)
    }

    func testATreeConflictAsksToReload() async {
        let stub = StubAppSettingsService()
        let tree = await categories(stub)
        stub.failing["categories.reorder"] = SettingsFailure(status: 409, code: "version_conflict", message: "Changed")
        tree.rename("c4", "Refunds")
        await tree.save()
        XCTAssertTrue(tree.conflict)
        XCTAssertEqual(tree.changeCount, 1, "the edit stays until Reload")
    }

    // ---- tickets blocks --------------------------------------------------------------

    func testIdSegmentsPreviewValidateAndSave() async {
        let stub = StubAppSettingsService()
        let m = TicketsIdSegmentsModel(service: stub, isOffline: { false })
        await m.load()
        XCTAssertEqual(m.by, "audience")
        XCTAssertEqual(m.values.map(\.key), ["b2b", "b2c"])
        XCTAssertEqual(m.preview, "ticket-B2B-123")
        m.setCode("b2c", "b2b")
        XCTAssertFalse(m.isValid, "codes must differ")
        await m.save()
        XCTAssertEqual(m.state, .failed(String(localized: "native.appSettings.idSegmentDuplicate")))
        m.setCode("b2c", "retail")
        await m.save()
        XCTAssertEqual(m.state, .saved)
        await m.choose("team")
        XCTAssertTrue(m.codes.isEmpty, "another field's codes mean nothing")
        XCTAssertEqual(m.values.map(\.key), ["Support", "Sales"])
        stub.gated = ["idSegment.set"]
        m.setCode("Support", "SUP")
        await m.save()
        XCTAssertEqual(m.state, .pending)
    }

    func testInboxRoutingRowsKeysAndUpdates() async {
        let stub = StubAppSettingsService()
        let m = TicketsInboxRoutingModel(service: stub, isOffline: { false })
        await m.load()
        XCTAssertEqual(m.inboxes.map(\.name), ["support@shop.example", "sales@shop.example", "Bug reports"])
        XCTAssertTrue(m.inboxes[1].needsReconnect)
        XCTAssertEqual(m.ingestURL(m.inboxes[2]), "https://liaison.example/webhooks/org-1/inboxes/i3/tickets/create")
        XCTAssertEqual(m.mailboxInboxes.map(\.id), ["i1", "i2"])
        await m.generateKey(m.inboxes[2])
        XCTAssertEqual(m.revealed, "LSK7QW2MX4PZ9TR3VB8N")
        m.dismissKey()
        XCTAssertNil(m.revealed)
        let first = m.inboxes[0].core
        let saved = await m.update(first)
        XCTAssertEqual(saved, .saved)
        let sent = stub.calls.last { $0.tool == "inboxes.update" }
        XCTAssertEqual(sent?.params["id"], .string("i1"))
        XCTAssertEqual(sent?.params["defaultTeam"], .string("Support"))
        XCTAssertEqual(sent?.write, true)
        stub.gated = ["inboxes.update"]
        let parked = await m.update(first)
        XCTAssertEqual(parked, .pending)
        stub.gated = []
        stub.failing["inboxes.update"] = SettingsFailure(status: 403, code: "forbidden", message: "no")
        let refused = await m.update(first)
        XCTAssertEqual(refused, .failed(String(localized: "tickets.inboxSaveForbidden")))
        let blank = await m.createApiInbox(name: "  ", replyVia: nil, replyFrom: "", team: "", sensitivity: "")
        XCTAssertEqual(blank, String(localized: "tickets.nameIsRequired"))
        let created = await m.createApiInbox(name: "Bugs", replyVia: "i1", replyFrom: "", team: "", sensitivity: "confidential")
        XCTAssertNil(created)
        XCTAssertEqual(stub.calls.last { $0.tool == "inboxes.create" }?.params["defaultSensitivity"], .string("confidential"))
        XCTAssertEqual(TicketsInboxRoutingModel.days("400", 7), 90)
        XCTAssertEqual(TicketsInboxRoutingModel.days("x", 7), 7)
    }

    // ---- values ----------------------------------------------------------------------

    func testDaysAndTimesNeverShiftWithTheZone() {
        XCTAssertEqual(SettingsDay.text(SettingsDay.date("2026-12-24")!), "2026-12-24")
        XCTAssertEqual(SettingsDay.timeText(SettingsDay.time("09:30")), "09:30")
        XCTAssertEqual(DurationEditor.Unit.of(7200), .hours)
        XCTAssertEqual(DurationEditor.Unit.of(86400 * 2), .days)
        XCTAssertEqual(DurationEditor.Unit.of(90), .minutes)
        XCTAssertEqual(SettingsOptions.of(JSONValue.parse(#"{"options":[{"value":"cal-1","label":"Team holidays"},"x"]}"#)!).map(\.label),
                       ["Team holidays", "x"])
    }

    // ---- review fixes: unit changes, live offline, lost reveal, load failures, fallbacks ----

    func testAUnitSaveSendsOnlyTheChangedFieldsNeverAnUnreadOne() async {
        // The stub answers hoursPerDay only: the shared calendar could not be read.
        let (model, stub) = await page("projects")
        let time = model.sections.first { $0.id == "time" }!
        model.commit(time, field(time, "hoursPerDay"), .number(7))
        XCTAssertEqual(model.unsavedCount(time), 1)
        model.saveUnit(time)
        await settle(model)
        XCTAssertEqual(stub.saves.last?.value, .object(["hoursPerDay": .number(7)]),
                       "the unread calendar is never sent (the server would clear it)")
        model.commit(time, field(time, "hoursPerDay"), .number(8))
        model.commit(time, field(time, "hoursPerDay"), .number(7))
        XCTAssertEqual(model.unsavedCount(time), 0, "back at the stored value: nothing to save")
    }

    func testOfflineFollowsTheAppLive() async {
        final class Net { var offline = true }
        let net = Net()
        let stub = StubAppSettingsService()
        let model = AppSettingsPageModel(app: "tickets", service: stub, isOffline: { net.offline })
        await model.load()
        let list = SettingsListModel(app: "tickets", block: apiKeysBlock(), service: stub, isOffline: { model.isOffline })
        XCTAssertTrue(model.isOffline)
        XCTAssertTrue(list.isOffline)
        net.offline = false
        XCTAssertFalse(model.isOffline, "back online without leaving the page")
        XCTAssertFalse(list.isOffline, "the blocks follow the page")
        let sig = model.sections.first { $0.id == "signature" }!
        model.commit(sig, field(sig, "signature.text"), .string("Back"))
        await settle(model)
        XCTAssertEqual(model.state(sig, field(sig, "signature.text")), .saved)
    }

    func testACreateAnsweredWithoutItsSecretSaysTheKeyIsLost() async {
        let stub = StubAppSettingsService()
        stub.replayCreates = true
        let list = SettingsListModel(app: "tickets", block: apiKeysBlock(), service: stub, isOffline: { false })
        await list.load()
        list.stageCreate(["label": .string("Zapier")])
        await list.save()
        XCTAssertTrue(list.revealed.isEmpty)
        XCTAssertTrue(list.revealLost, "a key that exists but can never be shown is said so")
    }

    func testALoadFailureHasItsOwnCalmLine() {
        XCTAssertEqual(SettingsLoadFailure(.offline), .offline)
        XCTAssertEqual(SettingsLoadFailure(SettingsFailure(status: 410, code: "app_disabled", message: "Off")), .appOff)
        XCTAssertEqual(SettingsLoadFailure(SettingsFailure(status: 404, code: "no_settings", message: "none")), .unavailable)
        XCTAssertEqual(SettingsLoadFailure(SettingsFailure(status: 403, code: "forbidden", message: "no")), .unavailable)
        XCTAssertEqual(SettingsLoadFailure(SettingsFailure(status: 429, code: nil, message: nil)), .rateLimited)
        XCTAssertEqual(SettingsLoadFailure(SettingsFailure(status: 503, code: nil, message: nil)), .failed)
    }

    func testABlocksDeclaredFallbackIsKept() {
        let json = JSONValue.parse(#"""
        {"sections":[{"id":"x","title":"X","scope":"user","blocks":[
          {"block":"list","ops":{"list":"a.list"},"columns":[{"key":"name","label":"Name"}],"fallback":{"text":"Manage these on the web.","href":"/settings/apps/x"}},
          {"block":"tree","ops":{"list":"t.list","create":"t.c","update":"t.u","reorder":"t.r","archive":"t.a"},"maxDepth":2,"fallback":{"text":"Tree on the web."}},
          {"block":"connections","fallback":{"text":"Connect on the web.","href":"/settings/apps/x#accounts"}},
          {"block":"custom","component":"MailAccounts","fallback":{"text":"Mailboxes on the web.","href":"/settings/apps/mail"}}]}]}
        """#)!
        let blocks = SettingsMapping.page(app: "x", json: json).first!.blocks
        guard case .list(let l) = blocks[0], case .tree(let t) = blocks[1], case .connections(let c) = blocks[2] else {
            return XCTFail("unexpected blocks \(blocks)")
        }
        XCTAssertEqual(l.fallback, SettingsFallback(text: "Manage these on the web.", href: "/settings/apps/x"))
        XCTAssertEqual(t.fallback, SettingsFallback(text: "Tree on the web.", href: nil))
        XCTAssertEqual(c.fallback, SettingsFallback(text: "Connect on the web.", href: "/settings/apps/x#accounts"))
        XCTAssertEqual(blocks[3], .custom(component: "MailAccounts", fallback: SettingsFallback(text: "Mailboxes on the web.", href: "/settings/apps/mail")))
    }
}

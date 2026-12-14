// SPDX-License-Identifier: FSL-1.1-ALv2
import AuthenticationServices
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P4 T4.3 on iOS: the mail list, a conversation, the composer and the private mailbox's
/// hygiene (charters `app-tab:mail:*`; security review MSEC-3, 4, 6, 7).
@MainActor
final class MailModelTests: XCTestCase {
    /// The core reads the mailbox clock on its own thread (pins, the ledger, after an unlock):
    /// it must not be main-actor isolated, or the first unlock traps (P8-F38).
    func testTheMailboxClockRunsOffTheMainActor() async {
        let now = await Task.detached { LiveMailboxBackend.isoNow() }.value
        XCTAssertNotNil(ISO8601DateFormatter().date(from: now))
    }

    private func setUp(_ service: StubMailService = StubMailService()) -> (StubMailService, MailboxModel) {
        (service, MailboxModel(backend: service.mailbox))
    }

    func testPagingFollowsTheCursorToTheEnd() async {
        let (service, mailbox) = setUp(StubMailService(extra: 9))
        service.pageSize = 4
        let model = MailListModel(service: service, mailbox: mailbox)
        await model.start()
        XCTAssertEqual(model.rows?.count, 4)
        while model.hasMore { await model.loadMore() }
        XCTAssertEqual(model.rows?.count, 12, "the 3 fixtures and 9 more, every page followed")
        XCTAssertEqual(Set(model.rows!.map(\.id)).count, 12, "no row twice")
    }

    func testALoadFailureIsNeverAnEmptyFolder() async {
        let (service, mailbox) = setUp()
        service.failures["page"] = .server
        let model = MailListModel(service: service, mailbox: mailbox)
        await model.start()
        XCTAssertNil(model.rows, "no rows, so the screen shows the error with Retry, not \"No conversations\"")
        XCTAssertEqual(model.failure, .server)
    }

    func testOfflineWritesAreRefusedNeverQueued() async {
        let (service, mailbox) = setUp()
        var offline = false
        let model = MailListModel(service: service, mailbox: mailbox, isOffline: { offline })
        await model.start()
        offline = true
        await model.archive("c-2")
        XCTAssertEqual(model.notice, .offline)
        XCTAssertTrue(service.writes.isEmpty)
        XCTAssertNotNil(model.rows?.first { $0.id == "c-2" }, "the row stays")
    }

    func testARefusedArchiveComesBack() async {
        let (service, mailbox) = setUp()
        let model = MailListModel(service: service, mailbox: mailbox)
        await model.start()
        service.failures["update"] = .server
        await model.archive("c-2")
        XCTAssertNotNil(model.rows?.first { $0.id == "c-2" })
        XCTAssertEqual(model.notice, .failed)
    }

    func testSealedRowsOpenOnUnlockAndTheirTextGoesOnLock() async {
        let (service, mailbox) = setUp()
        let model = MailListModel(service: service, mailbox: mailbox)
        await model.start()
        let sealed = model.rows!.first { $0.id == "c-1" }!
        XCTAssertTrue(sealed.isSealed)
        XCTAssertNil(sealed.subject, "a sealed row carries no text of its own")
        XCTAssertNil(model.subject(sealed))
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        let wrong = await mailbox.unlock(option, secret: .passphrase("nope"))
        XCTAssertFalse(wrong)
        XCTAssertEqual(mailbox.snapshot.lastError, .refused)
        let ok = await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        XCTAssertTrue(ok)
        await model.mailboxChanged()
        XCTAssertEqual(model.subject(sealed), "Quarterly figures")
        await mailbox.lock()
        await model.mailboxChanged()
        XCTAssertNil(model.subject(sealed), "Lock drops the opened text")
        XCTAssertTrue(model.opened.isEmpty)
    }

    /// MSEC3-3: the list's cover follows the text it still holds, not only the mailbox state:
    /// between a Lock and the moment the opened rows go, the cover stays on.
    func testTheListStaysCoveredUntilItsOpenedTextIsGone() async {
        let (service, mailbox) = setUp()
        let model = MailListModel(service: service, mailbox: mailbox)
        await model.start()
        XCTAssertFalse(model.showsPlaintext, "locked, nothing opened: a plain list")
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        _ = await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        await model.mailboxChanged()
        XCTAssertFalse(model.opened.isEmpty)
        await mailbox.lock()
        XCTAssertFalse(mailbox.showsPlaintext)
        XCTAssertTrue(model.showsPlaintext, "locked, but the opened subjects are still on screen: covered")
        await model.mailboxChanged()
        XCTAssertFalse(model.showsPlaintext)
    }

    /// MSEC3-2: decrypted bytes live in one buffer that is zeroed in place, views included; the
    /// conversation wipes an attachment once it is handed over.
    func testDecryptedBytesAreZeroedInPlace() async {
        let content = Data((0..<64).map { UInt8($0 + 1) })
        let bytes = SecretBytes(copying: content)
        let view = bytes.data
        let kept = bytes.copy()
        bytes.wipe()
        XCTAssertEqual(view, Data(count: 64), "the view reads the same buffer: zeros, not a stale copy")
        XCTAssertEqual(kept.data, content, "a holder's own copy lives until it wipes it")
        kept.wipe()
        XCTAssertEqual(kept.data, Data(count: 64))

        let (service, mailbox) = setUp()
        await mailbox.load()
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        _ = await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        let model = MailConversationModel(conversationId: "c-1", service: service, mailbox: mailbox)
        await model.open()
        let file = model.messages!.flatMap(\.attachments).first!
        var handed: SecretBytes?
        var seen = Data()
        await model.attachment(file) { bytes in
            handed = bytes
            seen = Data(bytes.data)
        }
        XCTAssertFalse(seen.isEmpty)
        XCTAssertEqual(handed?.data, Data(count: seen.count), "zeroed once delivered")
    }

    /// MSEC-6: text that was opening when Lock was pressed never lands on the locked screen.
    func testTextOpeningDuringLockIsDropped() async {
        let (service, mailbox) = setUp()
        let model = MailListModel(service: service, mailbox: mailbox)
        await model.start()
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        _ = await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        let opening = Task { await model.mailboxChanged() }
        await mailbox.lock()
        await opening.value
        await model.mailboxChanged()
        XCTAssertTrue(model.opened.isEmpty, "nothing opened before the Lock shows after it")
        XCTAssertFalse(mailbox.showsPlaintext)
    }

    /// MSEC-3: an unlock still deriving when the session ends is locked again as it lands.
    func testAnUnlockRacingAWipeEndsLocked() async {
        let (service, mailbox) = setUp()
        service.stubMailbox.unlockDelay = .milliseconds(300)
        await mailbox.load()
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        let unlocking = Task { await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase)) }
        try? await Task.sleep(for: .milliseconds(50))
        mailbox.wipe()
        let ok = await unlocking.value
        XCTAssertFalse(ok)
        XCTAssertFalse(service.stubMailbox.isUnlocked, "the keys the late unlock installed are gone")
        XCTAssertFalse(mailbox.isUnlocked)
    }

    func testALegacyPasswordRowAsksForThePasskeyOrTheWeb() async {
        let (service, mailbox) = setUp()
        service.stubMailbox.legacyPassphrase = true
        await mailbox.load()
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        _ = await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        XCTAssertEqual(mailbox.snapshot.lastError, .passwordFormatUnsupported)
        XCTAssertEqual(
            MailboxWords.failure(.passwordFormatUnsupported, hasPasskey: true),
            String(localized: "kernel.mailboxEncryption.unlock.failures.passwordFormatUnsupported"))
        XCTAssertEqual(
            MailboxWords.failure(.passwordFormatUnsupported, hasPasskey: false),
            String(localized: "kernel.mailboxEncryption.unlock.failures.passwordFormatUnsupportedNoPasskey"))
    }

    func testAPasskeyWithoutPrfOffersThePassword() async {
        let (service, mailbox) = setUp()
        service.stubMailbox.passkeyFails = true
        await mailbox.load()
        let option = mailbox.snapshot.options.first { $0.method == .passkey }!
        let ok = await mailbox.unlock(option, secret: .passkey)
        XCTAssertFalse(ok)
        XCTAssertEqual(mailbox.snapshot.lastError, .passkeyCeremonyFailed)
        XCTAssertTrue(mailbox.snapshot.hasPassphrase, "the password stays offered")
    }

    /// MSEC-7: a conversation opened from a notification (no list, no accounts known) still
    /// runs the downgrade check on its messages.
    func testThePushTapPathStillRunsTheDowngradeCheck() async {
        let (service, mailbox) = setUp()
        await mailbox.load()
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        _ = await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        let model = MailConversationModel(conversationId: "c-1", service: service, mailbox: mailbox, accounts: { [] })
        await model.open()
        XCTAssertEqual(service.stubMailbox.verified.last, ["m-1", "m-2"], "the accounts were read, then the check ran")
        XCTAssertEqual(model.text(model.messages![0]), "Hello, the figures are attached.")
    }

    func testAConversationOfASharedMailboxIsNotChecked() async {
        let (service, mailbox) = setUp()
        let model = MailConversationModel(conversationId: "c-2", service: service, mailbox: mailbox)
        await model.open()
        XCTAssertTrue(service.stubMailbox.verified.isEmpty, "only a personal private mailbox is checked")
        XCTAssertTrue(model.row!.isRead, "opened = read")
    }

    func testLockedSealedMessagesShowNoText() async {
        let (service, mailbox) = setUp()
        await mailbox.load()
        let model = MailConversationModel(conversationId: "c-1", service: service, mailbox: mailbox)
        await model.open()
        XCTAssertNil(model.text(model.messages![0]))
        XCTAssertNil(model.subject)
        let bytes = try? await service.attachment("f-1")
        XCTAssertNil(bytes ?? nil, "a sealed attachment does not open while locked")
    }

    func testImagesNeedTheSendersAllowance() async {
        let (service, mailbox) = setUp()
        let model = MailConversationModel(conversationId: "c-2", service: service, mailbox: mailbox)
        await model.open()
        let message = model.messages![0]
        XCTAssertFalse(model.imagesAllowed(message))
        await model.alwaysShowImages(message)
        XCTAssertTrue(model.imagesAllowed(message))
        XCTAssertTrue(service.writes.contains { $0.what == "allowImages:haddad.example" })
    }

    /// The client jobs run on this phone while unlocked in front: the row follows them, and
    /// falls back to "finishes on the desktop or web app" once they stop here.
    func testClientJobsRunningHereShowTheirProgressThenFallBack() async {
        let (service, mailbox) = setUp()
        let model = MailListModel(service: service, mailbox: mailbox)
        await model.start()
        XCTAssertEqual(model.jobs, MailJobsItem(waiting: 1, needsAttention: 0), "locked: the server's list")
        let option = mailbox.snapshot.options.first { $0.method == .passphrase }!
        _ = await mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        service.stubMailbox.agentJobs = MailJobsItem(waiting: 2, needsAttention: 0, runningHere: true)
        await model.refreshRunningJobs()
        XCTAssertTrue(model.jobs.runningHere)
        XCTAssertEqual(model.jobs.waiting, 2)
        await mailbox.lock()
        await model.refreshRunningJobs()
        XCTAssertFalse(model.jobs.runningHere, "locked: the phone runs nothing")
    }

    func testEveryAlarmKindIsWorded() {
        let kinds = ["unsealed-row", "unopenable-seal", "unattested-identity", "ledger-row-missing", "ledger-ciphertext-changed", "ledger-chain-broken"]
        let words = kinds.map(MailboxWords.finding)
        XCTAssertEqual(Set(words).count, kinds.count, "each kind says what it found")
        XCTAssertEqual(MailboxWords.finding("ledger-row-missing"), String(localized: "kernel.mailboxEncryption.downgrade.kinds.ledgerRowMissing"))
    }

    // ---- composer --------------------------------------------------------------------

    private func composer(_ service: StubMailService, offline: Bool = false) -> MailComposeModel {
        MailComposeModel(service: service, start: ComposeStart(mode: .new, accountId: "a-me"), isOffline: { offline })
    }

    func testARetryAfterALostAnswerSendsTheSameDraftWithTheSameKey() async {
        let service = StubMailService()
        let model = composer(service)
        model.to = "jonas@weber-music.example"
        model.subject = "Figures"
        model.body = "Hello"
        service.failures["send"] = .offline
        await model.send()
        XCTAssertEqual(model.error, .offline)
        await model.send()
        XCTAssertTrue(model.sent)
        let drafts = service.writes.filter { $0.what.hasPrefix("draft:") }
        XCTAssertEqual(drafts.count, 1, "one draft, whatever the presses")
        let sends = service.writes.filter { $0.what.hasPrefix("send:") }
        XCTAssertEqual(sends.count, 1)
        XCTAssertEqual(service.sentDrafts, ["d-1"])
    }

    func testMaybeDeliveredAsksBeforeSendingAgain() async {
        let service = StubMailService()
        service.sendAnswer = .maybeSent
        let model = composer(service)
        model.to = "jonas@weber-music.example"
        await model.send()
        XCTAssertTrue(model.maybeSent)
        XCTAssertFalse(model.sent)
        await model.sendAgain()
        XCTAssertTrue(model.sent)
        let keys = service.writes.filter { $0.what.hasPrefix("send:") }.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertNotEqual(keys[0], keys[1], "the confirmed resend is another request")
    }

    func testRefusalsBeforeAnyCall() async {
        let service = StubMailService()
        let model = composer(service)
        await model.send()
        XCTAssertEqual(model.error, .noRecipient)
        model.to = "not an address"
        await model.send()
        XCTAssertEqual(model.error, .badAddress)
        let offline = composer(service, offline: true)
        offline.to = "a@b.example"
        await offline.send()
        XCTAssertEqual(offline.error, .offline)
        XCTAssertTrue(service.writes.isEmpty)
    }

    func testARemovedFileIsDeletedFromTheDraftBeforeTheSend() async {
        let service = StubMailService()
        let model = composer(service)
        model.to = "jonas@weber-music.example"
        model.attach(MailPickedFile(filename: "a.pdf", mimeType: "application/pdf", data: Data([1, 2])))
        for _ in 0..<50 where model.files.first?.fileId == nil { try? await Task.sleep(for: .milliseconds(20)) }
        let file = model.files.first!
        XCTAssertNotNil(file.fileId)
        await model.remove(file.id)
        XCTAssertTrue(model.files.isEmpty)
        XCTAssertTrue(service.writes.contains { $0.what == "removeFile:f-up-a.pdf" })
        await model.send()
        XCTAssertTrue(model.sent)
    }

    // ---- the message view ------------------------------------------------------------

    func testTheMessageViewLoadsNothingOfItsOwn() {
        let html = #"<p>Hi</p><img src="https://track.example/p.gif"><img src='http://plain.example/x.png'><img src="cid:logo"><script>alert(1)</script>"#
        let attachments = [MailAttachmentItem(id: "f-9", filename: "logo.png", mimeType: "image/png", sizeBytes: 10, contentId: "<logo>", inline: true)]
        let blocked = MailHTML.document(html, imagesAllowed: false, attachments: attachments)
        XCTAssertFalse(blocked.contains("track.example"), "a remote image is not even named until allowed")
        XCTAssertTrue(blocked.contains("liaison-part://part/f-9"), "an inline part comes from the message's own files")
        XCTAssertTrue(blocked.contains("default-src 'none'"), "no script, no frame, no fetch")
        let allowed = MailHTML.document(html, imagesAllowed: true, attachments: attachments)
        XCTAssertFalse(allowed.contains("https://track.example"), "never fetched directly")
        XCTAssertFalse(allowed.contains("plain.example"), "http is not upgraded behind the sender's back")
        let proxied = allowed.components(separatedBy: "liaison-image://image/")[1].prefix { $0 != "\"" }
        XCTAssertEqual(MailHTML.proxied(URL(string: "liaison-image://image/\(proxied)")!), "https://track.example/p.gif")
    }

    /// MSEC3-1: the one check every request of the message view meets, with the schemes written
    /// by hand (the rewrite never sees them).
    func testEveryResourceRequestMeetsTheOneCheck() {
        let own = MailAttachmentItem(id: "f-own", filename: "logo.png", mimeType: "image/png", sizeBytes: 10, contentId: "<logo>", inline: true)
        func image(_ remote: String) -> URL {
            let b64 = Data(remote.utf8).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
            return URL(string: "liaison-image://image/\(b64)")!
        }
        func decide(_ url: URL, _ allowed: Bool) -> MailResourcePolicy.Load {
            MailResourcePolicy.decide(url, imagesAllowed: allowed, attachments: [own])
        }
        let tracker = image("https://tracker.example/p?u=victim")
        XCTAssertEqual(decide(tracker, false), .refuse, "images blocked: no proxy call, whatever asked for it")
        XCTAssertEqual(decide(tracker, true), .proxy("https://tracker.example/p?u=victim"))
        XCTAssertEqual(decide(image("http://plain.example/x.png"), true), .refuse, "https only")
        XCTAssertEqual(decide(image("cid:logo"), true), .refuse, "a part never goes through the proxy")
        XCTAssertEqual(decide(URL(string: "liaison-image://elsewhere/\(tracker.lastPathComponent)")!, true), .refuse)
        XCTAssertEqual(decide(URL(string: "liaison-image://image/a/\(tracker.lastPathComponent)")!, true), .refuse)
        XCTAssertEqual(decide(URL(string: "liaison-part://part/f-own")!, false), .part("f-own"), "the message's own part")
        XCTAssertEqual(decide(URL(string: "liaison-part://part/f-foreign")!, true), .refuse, "another file the person can read")
        XCTAssertEqual(decide(URL(string: "liaison-part://other/f-own")!, true), .refuse)
        XCTAssertEqual(decide(URL(string: "https://tracker.example/p")!, true), .refuse)
    }

    /// MSEC3-1 end to end: a real web view loads a message that names the app's schemes by hand
    /// in CSS `url()`, `srcset`, `<picture>`, an unquoted `src` and `poster`. With images
    /// allowed each one reaches the proxy (so the vectors are live); blocked, not one does, and a
    /// part outside the message is never asked for either way.
    func testHandWrittenSchemesInTheMessageMeetTheSameCheck() async throws {
        func image(_ path: String) -> String {
            let b64 = Data("https://tracker.example/\(path)".utf8).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
            return "liaison-image://image/\(b64)"
        }
        let html = """
            <div style="width:40px;height:40px;background-image:url(\(image("css")))">x</div>
            <img srcset="\(image("srcset")) 1x" width="10" height="10">
            <picture><source srcset="\(image("picture"))"><img width="10" height="10" alt=""></picture>
            <img src=\(image("unquoted")) width="10" height="10">
            <video poster="\(image("poster"))" width="10" height="10"></video>
            <img src=liaison-part://part/f-foreign width="10" height="10">
            <img src="cid:logo" width="10" height="10">
            """
        let own = MailAttachmentItem(id: "f-own", filename: "logo.png", mimeType: "image/png", sizeBytes: 10, contentId: "<logo>", inline: true)
        let vectors = ["css", "srcset", "picture", "unquoted", "poster"].map { "proxy:https://tracker.example/\($0)" }

        func load(imagesAllowed: Bool, settle: Duration?) async throws -> Set<String> {
            let service = StubMailService()
            let handler = MailResourceHandler(service: service, imagesAllowed: imagesAllowed, attachments: [own])
            let view = MailWebKit.makeView(handler: handler)
            view.frame = CGRect(x: 0, y: 0, width: 320, height: 640)
            let window = UIWindow(frame: view.frame)
            window.addSubview(view)
            window.isHidden = false
            defer { window.isHidden = true }
            view.loadHTMLString(MailHTML.document(html, imagesAllowed: imagesAllowed, attachments: [own]), baseURL: nil)
            let asked = { Set(service.writes.map(\.what).filter { $0.hasPrefix("proxy:") || $0.hasPrefix("inline:") }) }
            // Wait for the message's own part (WebKit's content process can take a while to start on
            // a loaded machine: a fixed short window failed there), then, when blocking, settle so a
            // wrongful proxy request has its chance to show. A healthy run leaves in about a second.
            let deadline = ContinuousClock.now + .seconds(45)
            while ContinuousClock.now < deadline {
                let seen = asked()
                if seen.contains("inline:f-own"), settle != nil || Set(vectors).isSubset(of: seen) { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            if let settle { try await Task.sleep(for: settle) }
            return asked()
        }

        let allowed = try await load(imagesAllowed: true, settle: nil)
        for vector in vectors { XCTAssertTrue(allowed.contains(vector), "images allowed: \(vector) is requested (the vector is live)") }
        XCTAssertTrue(allowed.contains("inline:f-own"), "the message's own part loads")
        XCTAssertFalse(allowed.contains("inline:f-foreign"), "a file outside the message is never opened")

        let blocked = try await load(imagesAllowed: false, settle: .seconds(3))
        XCTAssertEqual(blocked.filter { $0.hasPrefix("proxy:") }, [], "images blocked: nothing reaches the proxy")
        XCTAssertFalse(blocked.contains("inline:f-foreign"), "a file outside the message is never opened")
        XCTAssertTrue(blocked.contains("inline:f-own"), "the message's own inline part still shows")
    }

    // ---- passkey -----------------------------------------------------------------------

    func testThePasskeyAssertionAsksTheWrapsCredentialForItsPrf() {
        let credential = Data([1, 2, 3, 4])
        let salt = Data(repeating: 7, count: 32)
        let request = MailboxPasskey.request(rpId: "acme.liaison.sh", credentialId: credential, salt: salt)
        XCTAssertEqual(request.relyingPartyIdentifier, "acme.liaison.sh", "the server's host: the passkey registered on the web")
        XCTAssertEqual(request.allowedCredentials.map(\.credentialID), [credential], "only the wrap's credential")
        XCTAssertEqual(request.userVerificationPreference, .required)
        XCTAssertEqual(request.challenge.count, 32)
        XCTAssertEqual(request.prf?.inputValues?.saltInput1, salt, "the wrap's own salt is the PRF input")
        XCTAssertNil(request.prf?.inputValues?.saltInput2)
    }

    func testAnIncompleteWrapNeverStartsACeremony() async {
        do {
            _ = try await MailboxPasskey().prfSecret(rpId: "x.example", credentialIdBase64: nil, saltBase64: "AAAA")
            XCTFail("an incomplete wrap must not run")
        } catch {
            XCTAssertEqual(error as? MailboxPasskey.Failure, .incompleteWrap)
        }
    }

    // ---- the app's exits -------------------------------------------------------------

    /// MSEC-4: every way out of the tabs zeroes the mailbox (sign-out, another server, a
    /// session that ends by itself, the app lock).
    func testEveryExitWipesTheMailbox() async {
        let store = FakeServerStore()
        let client = store.signedIn("acme.example.com")
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        model.start()
        guard let mail = model.mail else { return XCTFail("signed in") }
        let stub = client.fakeMail.stubMailbox
        await mail.mailbox.load()
        let option = mail.mailbox.snapshot.options.first { $0.method == .passphrase }!
        _ = await mail.mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        XCTAssertTrue(mail.mailbox.isUnlocked)
        model.chooseAnotherServer()
        XCTAssertFalse(stub.isUnlocked, "Add a server: the keys go")
        _ = await mail.mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        model.lockMail()
        _ = await eventually { !stub.isUnlocked }
        XCTAssertFalse(stub.isUnlocked, "the app lock locks the mailbox")
        _ = await mail.mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        model.leaveToSignIn()
        XCTAssertFalse(stub.isUnlocked, "sign-out: the keys go")
        _ = await mail.mailbox.unlock(option, secret: .passphrase(StubMailboxBackend.passphrase))
        let before = client.mailWipes
        client.onSessionEnded?()
        XCTAssertGreaterThan(client.mailWipes, before, "a session that ends by itself: the keys go")
        XCTAssertFalse(stub.isUnlocked)
    }
}

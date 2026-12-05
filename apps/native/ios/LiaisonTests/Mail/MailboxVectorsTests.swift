// SPDX-License-Identifier: FSL-1.1-ALv2
import CryptoKit
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// The iOS primitives (`SwiftMailboxCrypto`: CryptoKit + CommonCrypto) against the vectors the
/// WEB code generated (`apps/web/scripts/native-mailbox-vectors.ts`), the same file the JVM tests
/// read: the primitives must give WebCrypto's bytes, and the shared session running on them must
/// open what the web opens, refuse what the web refuses, and find what the web's alarm finds.
///
/// Every set of the file that touches a primitive runs here (MSEC3-4). Three sets do not: they
/// are the shared Kotlin core's pure logic over already opened values, the same code on iOS and
/// Android, and the JVM runs them (`core/src/jvmTest/.../mailbox/`):
/// - `jobPrompts`: `buildJobPrompt`, the job's envelope as text (`MailboxJobVectorsTest`);
/// - `jobTurnResponder`: `AgentPlaintextResponder`'s turn, scope, lock, access, disclosure and cap
///   checks over messages already opened (`MailboxJobVectorsTest`); the opening itself is
///   `testOpensWhatTheWebOpens` and `testAttachmentResponderFilesOpenOrRefuseOnTheSwiftPrimitives`;
/// - `clientSearch`: `MailboxSearchIndex` and `answerClientSearch`, an in-memory index of opened
///   text that is never sealed (`MailboxAgentReadVectorsTest`). The only sealed shard the phone
///   writes is a job's result, `testSealsAJobResultExactlyAsTheWeb`.
final class MailboxVectorsTests: XCTestCase {
    private static let file = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("core/src/commonTest/resources/mailbox-crypto-vectors.json")

    private var v: [String: Any] = [:]
    private var text = ""
    private let crypto = SwiftMailboxCrypto()
    private let bridge = SwiftMailbox.shared
    private let decode = SwiftMailboxJson.shared

    override func setUpWithError() throws {
        let data = try Data(contentsOf: Self.file)
        v = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        text = String(decoding: data, as: UTF8.self)
    }

    // ---- helpers -------------------------------------------------------------------

    private func obj(_ any: Any?) -> [String: Any] { any as? [String: Any] ?? [:] }
    private func list(_ any: Any?) -> [Any] { any as? [Any] ?? [] }
    private func str(_ o: [String: Any], _ key: String) -> String { o[key] as? String ?? "" }
    private func b64(_ o: [String: Any], _ key: String) -> Data { Data(base64Encoded: str(o, key)) ?? Data() }
    private func k(_ d: Data) -> KotlinByteArray { bridge.bytes(data: d) }
    private func d(_ k: KotlinByteArray?) -> Data? { k.map { bridge.data(bytes: $0) as Data } }
    private func json(_ any: Any?) -> String {
        guard let any, let data = try? JSONSerialization.data(withJSONObject: any, options: [.fragmentsAllowed]) else { return "null" }
        return String(decoding: data, as: UTF8.self)
    }

    /// An element's JSON as Kotlin's parser reads it from the file (the plaintexts hold a U+FEFF
    /// that must arrive as the web wrote it).
    private func sel(_ path: Any...) -> String { decode.select(text: text, path: path.map { "\($0)" }) }

    private func code(_ run: () async throws -> Void) async -> String {
        do {
            try await run()
            return "NONE"
        } catch {
            guard let thrown = (error as NSError).userInfo["KotlinException"] as? KotlinThrowable else { return "OPEN_FAILED" }
            return bridge.errorCode(error: thrown)?.name ?? "OPEN_FAILED"
        }
    }

    private func unlocked() async throws -> MailboxSession {
        let session = bridge.session(crypto: crypto)
        try await bridge.unlock(
            session: session, request: MailboxUnlockRequest(
                userId: str(v, "userId"), method: .passphrase, secret: str(v, "passphrase"),
                wrap: decode.wrap(text: json(obj(v["wraps"])["passphrase"])),
                keyring: decode.keyring(text: json(v["keyring"]))))
        return session
    }

    // ---- primitives ----------------------------------------------------------------

    func testPrimitivesMatchWebCrypto() {
        let p = obj(v["primitives"])
        let protocol_ = MailboxProtocol(crypto: crypto)
        for any in list(p["hkdf"]) {
            let c = obj(any)
            XCTAssertEqual(d(protocol_.hkdf(ikm: k(b64(c, "ikm")), salt: k(b64(c, "salt")), info: k(b64(c, "info")))),
                b64(c, "okm"), str(c, "label"))
        }
        let pbkdf2 = obj(p["pbkdf2"])
        let normalized = Data(crypto.normalizeNfkc(value: str(pbkdf2, "passphrase")).utf8)
        XCTAssertEqual(normalized, b64(pbkdf2, "nfkcUtf8"), "NFKC as JavaScript's normalize")
        XCTAssertEqual(
            d(crypto.pbkdf2Sha256(password: k(normalized), salt: k(b64(pbkdf2, "salt")),
                iterations: Int32(pbkdf2["iterations"] as? Int ?? 0), lengthBytes: 32)),
            b64(pbkdf2, "output"), "PBKDF2-SHA-256 600k")
        let kw = obj(p["aesKw"])
        XCTAssertEqual(d(crypto.aesKeyWrap(kek: k(b64(kw, "kek")), key: k(b64(kw, "key")))), b64(kw, "wrapped"))
        XCTAssertEqual(d(crypto.aesKeyUnwrap(kek: k(b64(kw, "kek")), wrapped: k(b64(kw, "wrapped")))), b64(kw, "key"))
        XCTAssertNil(crypto.aesKeyUnwrap(kek: k(b64(kw, "key")), wrapped: k(b64(kw, "wrapped"))), "a wrong KEK fails RFC 3394")
        let gcm = obj(p["aesGcm"])
        XCTAssertEqual(
            d(crypto.aesGcmEncrypt(key: k(b64(gcm, "key")), iv: k(b64(gcm, "iv")), aad: k(b64(gcm, "aad")), plaintext: k(b64(gcm, "plaintext")))),
            b64(gcm, "ciphertext"))
        XCTAssertEqual(
            d(crypto.aesGcmDecrypt(key: k(b64(gcm, "key")), iv: k(b64(gcm, "iv")), aad: k(b64(gcm, "aad")), ciphertextWithTag: k(b64(gcm, "ciphertext")))),
            b64(gcm, "plaintext"))
        XCTAssertNil(
            crypto.aesGcmDecrypt(key: k(b64(gcm, "key")), iv: k(b64(gcm, "iv")), aad: k(Data()), ciphertextWithTag: k(b64(gcm, "ciphertext"))),
            "the AAD is bound")
        let hmac = obj(p["hmacSha256"])
        XCTAssertEqual(d(crypto.hmacSha256(key: k(b64(hmac, "key")), data: k(b64(hmac, "data")))), b64(hmac, "mac"))
        XCTAssertEqual(
            d(crypto.hmacSha256(key: k(Data()), data: k(Data("x".utf8)))),
            Data(HMAC<SHA256>.authenticationCode(for: Data("x".utf8), using: SymmetricKey(data: Data(count: 1)))),
            "an empty HMAC key is the all-zero block")
        let sha = obj(p["sha256"])
        XCTAssertEqual(d(crypto.sha256(data: k(b64(sha, "data")))), b64(sha, "digest"))
        XCTAssertEqual(crypto.randomBytes(size: 32).size, 32)
    }

    func testOffCurvePointsAreRefusedBeforeTheAgreement() {
        var xy = Data(count: 64)
        xy[63] = 1
        XCTAssertFalse(P256Point.isOnCurve(xy))
        XCTAssertNil(crypto.p256Agree(privatePkcs8: k(Data()), publicXy: k(xy)))
        let real = P256.KeyAgreement.PrivateKey()
        XCTAssertTrue(P256Point.isOnCurve(real.publicKey.rawRepresentation), "a real point is on the curve")
        let other = P256.KeyAgreement.PrivateKey()
        let ours = try? real.sharedSecretFromKeyAgreement(with: other.publicKey)
        XCTAssertEqual(
            d(crypto.p256Agree(privatePkcs8: k(real.derRepresentation), publicXy: k(other.publicKey.rawRepresentation))),
            ours.map { $0.withUnsafeBytes { Data($0) } })
        var bad = other.publicKey.rawRepresentation
        bad[40] ^= 1
        XCTAssertNil(crypto.p256Agree(privatePkcs8: k(real.derRepresentation), publicXy: k(bad)), "a flipped coordinate is off the curve")
    }

    // ---- the shared session on the Swift primitives -------------------------------------

    func testUnlocksAndRefusalsMatchTheNativeBuild() async {
        for any in list(v["unlocks"]) {
            let c = obj(any)
            let session = bridge.session(crypto: crypto)
            let method: MailboxUnlockMethod = str(c, "method") == "passkey_prf" ? .passkeyPrf : .passphrase
            let got = await code {
                try await self.bridge.unlock(
                    session: session, request: MailboxUnlockRequest(
                        userId: str(c, "userId"), method: method, secret: str(c, "secret"),
                        wrap: decode.wrap(text: json(c["wrap"])), keyring: decode.keyring(text: json(c["keyring"]))))
            }
            XCTAssertEqual(got, str(c, "expectNative"), "unlock \(str(c, "name"))")
            XCTAssertEqual(session.isUnlocked(), got == "NONE", "unlock \(str(c, "name")) leaves the session in the right state")
            session.lockNow()
            XCTAssertFalse(session.isUnlocked())
        }
    }

    func testOpensWhatTheWebOpensByteForByte() async throws {
        let session = try await unlocked()
        for i in list(v["messages"]).indices {
            let sealed = decode.sealedMessage(text: sel("messages", i, "sealed"))
            let withKeys = try await bridge.openMessage(session: session, sealed: sealed, withFieldKeys: true)
            XCTAssertEqual(withKeys, decode.openedMessage(text: sel("messages", i, "expected")), "message \(sealed.id)")
            let display = try await bridge.openMessage(session: session, sealed: sealed, withFieldKeys: false)
            XCTAssertEqual(display, decode.openedMessage(text: sel("messages", i, "expectedDisplay")))
        }
        for i in list(v["conversations"]).indices {
            let sealed = decode.sealedConversation(text: sel("conversations", i, "sealed"))
            let opened = try await bridge.openConversation(session: session, sealed: sealed, withFieldKeys: true)
            XCTAssertEqual(opened, decode.openedConversation(text: sel("conversations", i, "expected")), "conversation \(sealed.id)")
        }
        for i in list(v["approvalDrafts"]).indices {
            let sealed = decode.sealedApprovalDraft(text: sel("approvalDrafts", i, "sealed"))
            let opened = try await bridge.openApprovalDraft(session: session, sealed: sealed, withFieldKeys: true)
            XCTAssertEqual(opened, decode.openedApprovalDraft(text: sel("approvalDrafts", i, "expected")))
        }
        for any in list(v["attachments"]) {
            let c = obj(any)
            let sealed = decode.sealedAttachment(text: json(c["sealed"]))
            let opened = try await bridge.openAttachment(session: session, sealed: sealed, withFieldKeys: true)
            let expected = obj(c["expected"])
            XCTAssertEqual(d(opened.bytes)?.base64EncodedString(), str(expected, "bytesBase64"), "attachment \(sealed.fileId)")
            XCTAssertEqual(opened.fieldKey, str(expected, "fieldKey"))
        }
        session.lockNow()
    }

    func testRefusesEveryTamperedDowngradedOrForeignObject() async throws {
        let session = try await unlocked()
        let negatives = list(v["negatives"])
        XCTAssertFalse(negatives.isEmpty)
        for any in negatives {
            let c = obj(any)
            let got: String
            switch str(c, "op") {
            case "openMessage":
                got = await code { _ = try await self.bridge.openMessage(session: session, sealed: self.decode.sealedMessage(text: self.json(c["sealed"])), withFieldKeys: false) }
            case "openConversation":
                got = await code { _ = try await self.bridge.openConversation(session: session, sealed: self.decode.sealedConversation(text: self.json(c["sealed"])), withFieldKeys: false) }
            case "openAttachment":
                got = await code { _ = try await self.bridge.openAttachment(session: session, sealed: self.decode.sealedAttachment(text: self.json(c["sealed"])), withFieldKeys: false) }
            default:
                XCTFail("negative \(str(c, "name")): unknown op \(str(c, "op")), add it here")
                continue
            }
            XCTAssertEqual(got, str(c, "expect"), "negative \(str(c, "name"))")
            XCTAssertNotEqual(got, "NONE", "negative \(str(c, "name")) must not open")
        }
        session.lockNow()
    }

    func testLockedSessionRefusesEverythingAndForgetsKeys() async throws {
        let session = try await unlocked()
        let sealed = decode.sealedMessage(text: json(obj(list(v["messages"]).first)["sealed"]))
        try await bridge.lock(session: session)
        XCTAssertFalse(session.isUnlocked())
        let got = await code { _ = try await bridge.openMessage(session: session, sealed: sealed, withFieldKeys: false) }
        XCTAssertEqual(got, "MAILBOX_LOCKED")
    }

    /// What a phone WRITES (setup, a new password, a passkey) on the Swift primitives: the
    /// deterministic wraps are the web's bytes, fresh CryptoKit keys frame, wrap, unwrap and
    /// attest as the core expects (the core's framing is held to WebCrypto's exports on the JVM).
    func testMintsWhatTheWebWrites() throws {
        let mint = MailboxKeyMint(crypto: crypto)
        let userId = str(v, "userId")
        let accountKey = b64(v, "accountKey")
        let wraps = obj(v["wraps"])
        let password = obj(wraps["passphrase"])
        let passwordParams = obj(password["kdfParams"])
        let minted = mint.wrapWithPassphrase(
            accountKey: k(accountKey), passphrase: str(v, "passphrase"), salt: k(b64(passwordParams, "salt")), userId: userId)
        XCTAssertEqual(minted.wrappedAccountKey, str(password, "wrappedAccountKey"), "the web's password wrap, byte for byte")
        XCTAssertEqual(minted.kdfParams.kdf, "pbkdf2-sha256")
        XCTAssertEqual(minted.kdfParams.iterations?.int64Value, 600_000)

        let passkey = obj(wraps["passkey"])
        let passkeyParams = obj(passkey["kdfParams"])
        let prf = mint.provenPasskeyWrap(
            accountKey: k(accountKey), prfSecret: k(b64(v, "prfSecret")), salt: k(b64(passkeyParams, "salt")), userId: userId,
            credentialId: k(b64(v, "credentialId")))
        XCTAssertEqual(prf.wrappedAccountKey, str(passkey, "wrappedAccountKey"), "the web's passkey wrap, byte for byte")

        // The web's Ed25519 seed gives the web's public key on CryptoKit.
        let entry = obj(list(v["keyring"]).first)
        let keyId = Int32(entry["keyId"] as? Int ?? 0)
        let aad = MailboxBlob.shared.aad(
            header: MailboxBlob.shared.header(version: 1, keyId: keyId),
            context: MailboxAad.shared.keyringWrap(userId: userId, keyId: keyId, part: "sign"))
        let signPkcs8 = try XCTUnwrap(d(crypto.aesGcmDecrypt(
            key: k(accountKey), iv: k(b64(entry, "signWrapIv")), aad: aad, ciphertextWithTag: k(b64(entry, "wrappedSignPrivate")))))
        XCTAssertEqual(d(crypto.ed25519PublicKey(seed: k(Data(signPkcs8.suffix(32))))), Data(b64(entry, "signSpki").suffix(32)))

        // Fresh keys: P-256 from CryptoKit in the web's PKCS#8 framing, unwrapped again by the core.
        let fresh = mint.generateAccountKey()
        let a = mint.generateIdentity(accountKey: fresh, userId: userId, keyId: 1, status: "active")
        let b = mint.generateIdentity(accountKey: fresh, userId: userId, keyId: 2, status: "active")
        XCTAssertTrue(crypto.p256PrivateKeyIsValid(pkcs8: a.identity.ecdhPkcs8))
        let ab = d(crypto.p256Agree(privatePkcs8: a.identity.ecdhPkcs8, publicXy: k(Data(Data(base64Encoded: b.entry.ecdhSpki)!.suffix(64)))))
        let ba = d(crypto.p256Agree(privatePkcs8: b.identity.ecdhPkcs8, publicXy: k(Data(Data(base64Encoded: a.entry.ecdhSpki)!.suffix(64)))))
        XCTAssertNotNil(ab)
        XCTAssertEqual(ab, ba)
        let protocol_ = MailboxProtocol(crypto: crypto)
        let identities = [
            AttestedIdentity(
                keyId: 1, status: "active", ecdhSpki: k(Data(base64Encoded: a.entry.ecdhSpki)!), signSpki: k(Data(base64Encoded: a.entry.signSpki)!))
        ]
        let attestation = mint.signKeyringAttestation(signSeed: a.identity.signSeed, userId: userId, identities: identities)
        XCTAssertTrue(protocol_.verifyKeyringAttestation(
            signPublicSpki: k(Data(base64Encoded: a.entry.signSpki)!), userId: userId, identities: identities, attestation: attestation))
        a.identity.wipe()
        b.identity.wipe()
    }

    func testAttestationAndAckVerifyAsOnTheWeb() async throws {
        let protocol_ = MailboxProtocol(crypto: crypto)
        let a = obj(v["attestation"])
        let entry = obj(list(v["keyring"]).first)
        let identities = [
            AttestedIdentity(
                keyId: Int32(entry["keyId"] as? Int ?? 0), status: str(entry, "status"),
                ecdhSpki: k(b64(entry, "ecdhSpki")), signSpki: k(b64(entry, "signSpki")))
        ]
        XCTAssertEqual(d(protocol_.encodeKeyringStatement(userId: str(a, "userId"), identities: identities)), b64(a, "statement"))
        XCTAssertTrue(protocol_.verifyKeyringAttestation(
            signPublicSpki: k(b64(a, "signSpki")), userId: str(a, "userId"), identities: identities, attestation: k(b64(a, "signature"))))
        XCTAssertFalse(protocol_.verifyKeyringAttestation(
            signPublicSpki: k(b64(a, "signSpki")), userId: str(a, "userId"), identities: identities, attestation: k(b64(a, "foreignSignature"))))
        XCTAssertFalse(protocol_.verifyKeyringAttestation(
            signPublicSpki: k(b64(a, "signSpki")), userId: "someone-else", identities: identities, attestation: k(b64(a, "signature"))))

        let ack = obj(v["ack"])
        let request = decode.ackRequest(text: json(ack["request"]))
        let ids = (ack["idsForDigest"] as? [String]) ?? []
        XCTAssertEqual(d(protocol_.idSetDigest(messageIds: ids))?.base64EncodedString(), request.idSetDigest)
        let statement = protocol_.encodeAckStatement(
            userId: str(v, "userId"), accountId: request.accountId, keyId: decode.ackSigned(text: json(ack["signed"])).keyId,
            nonce: request.nonce, count: request.count, idSetDigest: k(Data(base64Encoded: request.idSetDigest) ?? Data()),
            backfillCursor: request.backfillCursor)
        XCTAssertEqual(d(statement), b64(ack, "statement"))
        let web = decode.ackSigned(text: json(ack["signed"]))
        // The web's signature verifies under the keyring's signing key on the Swift primitives.
        let signPublic = Data(b64(entry, "signSpki").suffix(32))
        XCTAssertTrue(crypto.ed25519Verify(publicKey: k(signPublic), message: statement, signature: k(Data(base64Encoded: web.signature) ?? Data())))
        // Ours: the same key id over the same statement, and it verifies (CryptoKit hedges Ed25519, so the bytes differ).
        let session = try await unlocked()
        let ours = try await bridge.signAck(session: session, request: request)
        XCTAssertEqual(ours.keyId, web.keyId)
        let sig = Data(base64Encoded: ours.signature) ?? Data()
        XCTAssertEqual(sig.count, 64)
        XCTAssertTrue(crypto.ed25519Verify(publicKey: k(signPublic), message: statement, signature: k(sig)))
        var tampered = sig
        tampered[0] ^= 1
        XCTAssertFalse(crypto.ed25519Verify(publicKey: k(signPublic), message: statement, signature: k(tampered)))
        session.lockNow()
    }

    func testDowngradeAlarmFindsWhatTheWebFinds() async throws {
        let session = try await unlocked()
        for any in list(v["alarm"]) {
            let c = obj(any)
            let report = try await bridge.verifySyncBatch(
                crypto: crypto, userId: str(c, "userId"), identities: decode.identities(text: json(c["identities"])),
                trustedSignSpki: str(c, "trustedSignSpki"), rows: decode.sealedMessages(text: json(c["rows"])),
                session: session, detectedAt: "2026-12-01T00:00:00.000Z")
            let expect = obj(c["expect"])
            let kinds = list(expect["kinds"]).map { obj($0) }.map { "\(str($0, "kind"))|\(str($0, "subject"))" }
            XCTAssertEqual(report.findings.map { "\($0.kind)|\($0.subject)" }, kinds, "alarm \(str(c, "name"))")
            XCTAssertEqual(report.verifiedIds, (expect["verifiedIds"] as? [String]) ?? [], "alarm \(str(c, "name"))")
            XCTAssertEqual(report.identitiesAttested, (expect["identitiesAttested"] as? Bool) ?? false)
        }
        session.lockNow()
    }

    /// A client job's result sealed on the Swift primitives: with the web's own IV the very same
    /// bytes, with a fresh IV a blob that still opens; the web's seal opens here.
    func testSealsAJobResultExactlyAsTheWeb() async throws {
        let session = try await unlocked()
        let cases = list(v["sealedResults"])
        XCTAssertFalse(cases.isEmpty)
        for any in cases {
            let c = obj(any)
            let blob = str(c, "blob"), plaintext = str(c, "plaintext"), shard = str(c, "shardId")
            XCTAssertEqual(shard, "client-job:\(str(c, "jobId"))")
            let opened = try await bridge.openIndexShard(session: session, shardId: shard, blob: blob)
            XCTAssertEqual(opened, plaintext, "opens the web's sealed result")
            let iv = Data(Data(base64Encoded: blob)!.dropFirst(2).prefix(12))
            let again = try await bridge.sealIndexShard(session: session, shardId: shard, plaintext: plaintext, iv: k(iv))
            XCTAssertEqual(again, blob, "seals byte for byte")
            let fresh = try await bridge.sealIndexShard(session: session, shardId: shard, plaintext: plaintext, iv: nil)
            XCTAssertNotEqual(fresh, blob)
            let reopened = try await bridge.openIndexShard(session: session, shardId: shard, blob: fresh)
            XCTAssertEqual(reopened, plaintext)
        }
        for any in list(v["sealedResultRefusals"]) {
            let c = obj(any)
            if c["otherAccount"] as? Bool == true { continue }
            let got = await code { _ = try await self.bridge.openIndexShard(session: session, shardId: self.str(c, "shardId"), blob: self.str(c, "blob")) }
            XCTAssertEqual(got, str(c, "expect"), "sealed result \(str(c, "name"))")
        }
        session.lockNow()
    }

    /// The downgrade ledger's digests and D8 MACs on the Swift primitives, as the web wrote them.
    func testKeepsTheWebsMacLedgerByteForByte() async throws {
        let session = try await unlocked()
        let ledger = obj(v["ledger"])
        for (i, any) in list(ledger["rows"]).enumerated() {
            let row = obj(any)
            let sealed = decode.sealedMessage(text: sel("ledger", "rows", i, "sealed"))
            XCTAssertEqual(bridge.ledgerCanonical(row: sealed), str(row, "canonical"))
            XCTAssertEqual(bridge.ledgerDigest(crypto: crypto, row: sealed), str(obj(row["ledgerRow"]), "ciphertextDigest"))
        }
        let statements = (ledger["statements"] as? [String]) ?? []
        let macs = try await bridge.ledgerMac(session: session, statements: statements)
        XCTAssertEqual(macs, list(ledger["entries"]).map { str(obj($0), "mac") }, "D8 MACs")
        session.lockNow()
    }

    /// The agent's attachment reads (the web's attachment-opener.ts behind its responder): every
    /// sealed file the cases hand the opener goes through the Swift primitives here; it opens to
    /// the web's bytes, and a tampered chunk does not open, so the all-or-nothing answer the core
    /// gives (its cap, lock and turn rules are the shared Kotlin, proven by the JVM vectors) rests
    /// on these primitives.
    func testAttachmentResponderFilesOpenOrRefuseOnTheSwiftPrimitives() async throws {
        let session = try await unlocked()
        let attachments = list(v["attachments"]).map { obj($0) }
        var checked = 0
        for any in list(v["attachmentResponder"]) {
            let c = obj(any)
            for fileAny in list(c["files"]) {
                let f = obj(fileAny)
                guard let index = f["attachment"] as? Int else { continue }
                var sealed = obj(attachments[index]["sealed"])
                if let at = f["flipAt"] as? Int, var bytes = Data(base64Encoded: str(sealed, "ciphertext")) {
                    let i = at < 0 ? bytes.count + at : at
                    bytes[i] ^= 1
                    sealed["ciphertext"] = bytes.base64EncodedString()
                }
                let payload = decode.sealedAttachment(text: json(sealed))
                let tampered = f["flipAt"] != nil
                do {
                    let opened = try await bridge.openAttachment(session: session, sealed: payload, withFieldKeys: false)
                    XCTAssertFalse(tampered, "\(str(c, "name")): a tampered chunk must not open")
                    XCTAssertEqual(d(opened.bytes)?.base64EncodedString(), str(obj(attachments[index]["expected"]), "bytesBase64"), str(c, "name"))
                } catch {
                    XCTAssertTrue(tampered, "\(str(c, "name")): \(error)")
                }
                checked += 1
            }
        }
        XCTAssertGreaterThanOrEqual(checked, 10)
        session.lockNow()
    }

    /// The relayed agent-mail-access switch: the web's statement, its D8 MAC on the Swift
    /// primitives, and the apply rules (an OFF unsigned, an ON only with this session's MAC).
    func testAppliesTheRelayedAgentMailAccessSwitchAsTheWeb() async throws {
        let session = try await unlocked()
        let a = obj(v["agentMailAccess"])
        let at = Int64(a["at"] as? Int ?? 0)
        let user = str(v, "userId")
        XCTAssertEqual(AgentMailAccess.companion.statement(userId: str(a, "userId"), enabled: true, at: at), str(a, "statement"))
        let macs = try await bridge.ledgerMac(session: session, statements: [str(a, "statement")])
        XCTAssertEqual(macs, [str(a, "mac")], "the web's MAC, on CryptoKit and CommonCrypto")

        func apply(_ access: AgentMailAccess, _ on: Bool, _ when: Int64, _ mac: String?, _ with: MailboxSession?) async throws -> Bool {
            try await bridge.applyAgentMailAccess(
                access: access, remoteEnabled: on, remoteAt: when, remoteMac: mac, userId: user, session: with).boolValue
        }
        let access = AgentMailAccess(store: InMemorySecureStore(), storeKey: "k")
        XCTAssertTrue(access.enabled(), "default on, like the web")
        let off = try await apply(access, false, at, nil, nil)
        XCTAssertTrue(off, "an OFF applies unsigned")
        XCTAssertFalse(access.enabled())
        let forged = try await apply(access, true, at + 1, "forged", session)
        XCTAssertFalse(forged, "a forged ON is refused")
        let otherTime = try await apply(access, true, at + 1, str(a, "mac"), session)
        XCTAssertFalse(otherTime, "a MAC for another time is refused")
        let locked = try await apply(access, true, at + 1, str(a, "mac"), nil)
        XCTAssertFalse(locked, "a locked phone cannot verify an ON")
        XCTAssertFalse(access.enabled())

        let signed = AgentMailAccess(store: InMemorySecureStore(), storeKey: "k")
        let earlierOff = try await apply(signed, false, at - 1, nil, nil)
        XCTAssertTrue(earlierOff)
        let webOn = try await apply(signed, true, at, str(a, "mac"), session)
        XCTAssertTrue(webOn, "the web's signed ON applies")
        XCTAssertTrue(signed.enabled())
        let olderOff = try await apply(signed, false, at - 5, nil, nil)
        XCTAssertFalse(olderOff, "an older OFF cannot undo a newer ON")
        session.lockNow()
    }

    func testAesGcmEncryptReproducesTheStoredBlob() {
        let check = obj(v["fieldSealCheck"])
        let context = obj(check["context"])
        let protocol_ = MailboxProtocol(crypto: crypto)
        let ctx = MailboxAadContext(context: str(context, "context"), fieldName: str(context, "fieldName"), entityId: str(context, "entityId"))
        XCTAssertTrue(protocol_.sealedFieldMatches(
            fieldKey: k(b64(check, "fieldKey")), context: ctx, blob: k(b64(check, "blob")), plaintext: k(Data(str(check, "plaintext").utf8))))
        XCTAssertFalse(protocol_.sealedFieldMatches(
            fieldKey: k(b64(check, "fieldKey")), context: ctx, blob: k(b64(check, "blob")), plaintext: k(Data("other".utf8))))
    }
}

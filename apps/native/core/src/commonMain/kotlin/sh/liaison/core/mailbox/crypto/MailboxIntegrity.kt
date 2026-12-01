// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import kotlinx.serialization.Serializable

/** downgrade-detector.ts `DOWNGRADE_FINDING_KINDS` (the ledger kinds need the web's local ledger). */
object MailboxFindingKind {
    const val UNSEALED_ROW = "unsealed-row"
    const val UNOPENABLE_SEAL = "unopenable-seal"
    const val UNATTESTED_IDENTITY = "unattested-identity"
}

/** downgrade-detector.ts `DowngradeFinding`: what the alarm shows, and what clearing it records. */
@Serializable
data class MailboxFinding(val kind: String, val subject: String, val detectedAt: String)

/** The public half of one identity as `GET /api/mailbox-keys/me` lists it. */
@Serializable
data class MailboxIdentityView(
    val keyId: Int,
    val status: String,
    val ecdhPublicKey: String,
    val signPublicKey: String,
    val attestation: String,
)

class MailboxVerifyReport(
    val findings: List<MailboxFinding>,
    val verifiedIds: List<String>,
    val deferredIds: List<String>,
    val identitiesAttested: Boolean,
)

/**
 * The downgrade alarm's checks (downgrade-detector.ts `verifySyncBatch`): the
 * keyring the server lists must be attested by the signing key this device
 * pinned, every row in a private mailbox must carry a seal, and every seal must
 * open under this keyring. An operator who strips encryption from new mail,
 * swaps in a key it holds, or injects an identity raises a finding. The web's
 * persisted MAC ledger is not ported (it needs a local store of its own).
 */
class MailboxIntegrity(crypto: MailboxCrypto) {
    private val protocol = MailboxProtocol(crypto)

    /** downgrade-detector.ts `identitiesAreAttested`: one valid attestation over the WHOLE listed keyring. */
    fun identitiesAreAttested(userId: String, identities: List<MailboxIdentityView>, trustedSignSpki: String): Boolean {
        if (identities.isEmpty()) return true
        val attested = try {
            identities.map {
                AttestedIdentity(it.keyId, it.status, MailboxBytes.fromBase64(it.ecdhPublicKey), MailboxBytes.fromBase64(it.signPublicKey))
            }
        } catch (_: MailboxProtocolException) {
            return false
        }
        val signPublicKey = try {
            MailboxBytes.fromBase64(trustedSignSpki)
        } catch (_: MailboxProtocolException) {
            return false
        }
        for (identity in identities) {
            val attestation = try {
                MailboxBytes.fromBase64(identity.attestation)
            } catch (_: MailboxProtocolException) {
                continue
            }
            val ok = try {
                protocol.verifyKeyringAttestation(signPublicKey, userId, attested, attestation)
            } catch (_: Exception) {
                false
            }
            if (ok) return true
        }
        return false
    }

    /** downgrade-detector.ts `verifySyncBatch`. A locked session defers the rows, it never passes them. */
    suspend fun verifySyncBatch(
        userId: String,
        identities: List<MailboxIdentityView>,
        trustedSignSpki: String,
        rows: List<SealedMessagePayload>,
        session: MailboxSession,
        detectedAt: String,
        maxRows: Int = MAX_ROWS_PER_SYNC,
    ): MailboxVerifyReport {
        val found = mutableListOf<MailboxFinding>()
        val attested = identitiesAreAttested(userId, identities, trustedSignSpki)
        if (!attested) found += MailboxFinding(MailboxFindingKind.UNATTESTED_IDENTITY, "keyring", detectedAt)
        val limit = maxOf(0, maxRows)
        val batch = rows.take(limit)
        val deferred = rows.drop(limit).map { it.id }
        val verified = mutableListOf<String>()
        if (batch.isNotEmpty()) {
            val verdicts = try {
                session.verifySeals(batch)
            } catch (error: MailboxCryptoException) {
                if (error.code == MailboxErrorCode.MAILBOX_LOCKED) {
                    return MailboxVerifyReport(found, emptyList(), batch.map { it.id } + deferred, attested)
                }
                throw error
            }
            for (verdict in verdicts) {
                when {
                    !verdict.sealed -> found += MailboxFinding(MailboxFindingKind.UNSEALED_ROW, verdict.id, detectedAt)
                    !verdict.opens -> found += MailboxFinding(MailboxFindingKind.UNOPENABLE_SEAL, verdict.id, detectedAt)
                    else -> verified += verdict.id
                }
            }
        }
        return MailboxVerifyReport(found, verified, deferred, attested)
    }

    companion object {
        const val MAX_ROWS_PER_SYNC = 200
    }
}

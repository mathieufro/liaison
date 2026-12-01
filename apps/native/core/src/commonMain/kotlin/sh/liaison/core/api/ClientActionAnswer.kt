// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.contract.ContractJson

/**
 * One answer of a token-bound Read and sign step (LiaisonApi.clientActionStep): the status
 * and the bare body, JSON or bytes (the PDF, a page picture) with their media type.
 */
class ClientActionAnswer(val status: Int, val contentType: String, val bytes: ByteArray, val traceId: String) {
    val isJson: Boolean get() = contentType == "application/json"

    /** The JSON body, or null when the answer is bytes, empty or not JSON. */
    fun json(): JsonElement? =
        if (!isJson || bytes.isEmpty()) null else runCatching { ContractJson.parseToJsonElement(bytes.decodeToString()) }.getOrNull()

    /** `error.code` of a refusal (`{error: {code}}`), when it has one. */
    fun errorCode(): String? = ((json() as? JsonObject)?.get("error") as? JsonObject)?.str("code")

    /** `state` of a page frame or of `{state: "down"}`, when the body has one. */
    fun state(): String? = (json() as? JsonObject)?.str("state")

    private fun JsonObject.str(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
}

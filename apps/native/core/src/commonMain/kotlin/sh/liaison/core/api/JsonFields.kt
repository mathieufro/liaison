// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull

/**
 * For Swift: a top-level field of a JSON object the contract leaves untyped (a realtime
 * event's `data`, the created thread of `POST /api/threads`). Swift cannot read a Kotlin
 * `JsonObject` directly; these answer null when [element] is not an object, the field is
 * absent, or it holds another kind of value.
 */
object JsonFields {
    /** The string at [key] (`"threadId"`, `"id"`); null for a number, a boolean or null. */
    fun string(element: JsonElement?, key: String): String? {
        val value = (element as? JsonObject)?.get(key) as? JsonPrimitive ?: return null
        return if (value.isString) value.content else null
    }

    /** The string [element] itself is (a map value such as an approval payload's `ticketId`); null otherwise. */
    fun text(element: JsonElement?): String? {
        val value = element as? JsonPrimitive ?: return null
        return if (value.isString) value.content else null
    }

    /** The boolean at [key] (`"isArchived"`); null when it is not one. */
    fun boolean(element: JsonElement?, key: String): Boolean? {
        val value = (element as? JsonObject)?.get(key) as? JsonPrimitive ?: return null
        return if (value.isString) null else value.booleanOrNull
    }

    /** The whole number at [key] (`"unreadCount"`); null for a string, a fraction or null. */
    fun int(element: JsonElement?, key: String): Int? {
        val value = (element as? JsonObject)?.get(key) as? JsonPrimitive ?: return null
        return if (value.isString) null else value.intOrNull
    }
}

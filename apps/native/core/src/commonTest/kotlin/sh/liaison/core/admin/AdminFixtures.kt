// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

/** Server-shaped admin answers (the shapes `apps/api/src/modules/permissions/native-contract.ts` and friends validate). */
object AdminFixtures {
    fun user(id: String, name: String, status: String = "active", email: String = "$id@example.com") =
        """{"id":"$id","email":"$email","name":"$name","status":"$status","createdAt":"2026-01-01T00:00:00Z","roles":[{"id":"r-admin","name":"Admin"}]}"""

    fun people(rows: List<String>, page: Int, total: Int) = """{"data":[${rows.joinToString(",")}],"meta":{"page":$page,"limit":100,"total":$total}}"""

    const val PERSON = """{"data":{"id":"u1","email":"ada@example.com","name":"Ada","status":"active","createdAt":"2026-01-01T00:00:00Z",
        "updatedAt":"2026-01-01T00:00:00Z","lastLoginAt":null,"locale":null,"timezone":null,"avatarUrl":null,"deniedApps":[],
        "roles":[{"id":"r-sales","name":"Sales","description":null}],
        "effectiveScopes":[
          {"scope":"tickets:read","direct":false,"fromRoles":["Sales"],"everyMember":false,"mcpAccess":false},
          {"scope":"kernel:org:admin","direct":true,"fromRoles":[],"everyMember":false,"mcpAccess":false}],
        "dimensions":{"region":{"direct":["EU"],"inherited":[{"roleId":"r-sales","roleName":"Sales","values":["US"]}]}}}}"""

    const val SCOPES = """{"data":[
        {"scope":"tickets","app":"tickets","description":"Everything in tickets"},
        {"scope":"tickets:write","app":"tickets"},
        {"scope":"tickets:read","app":"tickets"},
        {"scope":"kernel:users:admin","app":"kernel"},
        {"scope":"*","app":"*"}]}"""

    const val DIMENSIONS = """{"data":[{"key":"region","app":"kernel","type":"enum","label":"Region","description":"Sales region","values":["US","EU","APAC"],"order":["EU","US","APAC"]}]}"""

    fun export(id: String, status: String, expiresAt: String? = null, error: String? = null) =
        """{"id":"$id","status":"$status","createdAt":"2026-12-01T10:00:00Z","requestedVia":"settings","requestedByName":"Ada","bytes":2048,
        "completedAt":null,"error":${error?.let { "\"$it\"" } ?: "null"},"expiresAt":${expiresAt?.let { "\"$it\"" } ?: "null"},"requestedBy":"u1"}"""

    fun run(id: String, status: String) = """{"id":"$id","orgId":"o1","status":"$status","sourceLabel":"jira","createdAt":"2026-12-01T10:00:00Z",
        "counts":{"ticket":{"created":3,"skipped":1,"failed":0},"contact":{"created":2,"skipped":0,"failed":1}},"cancelRequested":false,"dryRun":false,
        "errors":[],"kindSet":["ticket"],"mode":"api","placeholders":false,"report":{},"source":{},"approvalRequestId":null,
        "finishedAt":null,"heartbeatAt":null,"startedAt":null,"startedBy":"u1"}"""
}

// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import sh.liaison.core.auth.TokenScopes

/**
 * The admin sections of Settings (web `framework/bootstrap.ts` settings sections: id, href,
 * `adminScope`), in the web's order. A section is absent without its scope; the server's
 * `requireScope` stays authoritative, so a section shown to someone whose token changed
 * answers 403 and the screen says so.
 */
enum class AdminSection(val id: String, val path: String, val scope: String) {
    USAGE("usage", "/settings/usage", "kernel:billing:read"),
    ORG("org", "/settings/admin/org", "kernel:org:admin"),
    DOCUMENTS("documents", "/settings/admin/documents", "kernel:org:admin"),
    USERS("users", "/settings/admin/users", "kernel:users:admin"),
    ROLES("roles", "/settings/admin/roles", "kernel:users:admin"),
    SYSTEM("system", "/settings/system", "kernel:org:admin"),
    ;

    /** Whether the section takes an item id in its link (`/settings/admin/users/<id>`). */
    val takesId: Boolean get() = this == USERS || this == ROLES || this == DOCUMENTS

    companion object {
        /** The sections [scopes] open, in order. */
        fun visible(scopes: List<String>): List<AdminSection> = entries.filter { TokenScopes.granted(it.scope, scopes) }

        fun ofId(id: String): AdminSection? = entries.firstOrNull { it.id == id }
    }
}

/**
 * What the admin screens offer beyond seeing a section: each action is shown only to who
 * may take it (checklist 12, P5 item 15); the server refuses the rest anyway.
 */
data class AdminRights(val scopes: List<String>) {
    fun has(scope: String): Boolean = TokenScopes.granted(scope, scopes)

    val users: Boolean get() = has(USERS_ADMIN)
    val org: Boolean get() = has(ORG_ADMIN)
    val billing: Boolean get() = has(BILLING_READ)

    /** Undo an import run (`POST /api/imports/:id/undo`). */
    val undoImports: Boolean get() = has("kernel:imports:undo")

    /** Upload, preview and start an import (`/api/imports/previews`, `/start`). */
    val runImports: Boolean get() = has("kernel:imports:run")

    companion object {
        const val USERS_ADMIN = "kernel:users:admin"
        const val ORG_ADMIN = "kernel:org:admin"
        const val BILLING_READ = "kernel:billing:read"
    }
}

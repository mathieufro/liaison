// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

/**
 * Whose data something is: one signed-in user in one org of one server (P1C-6). The
 * offline cache, the realtime resume cursor and the live agent turns are kept per scope,
 * so a second account on the same device (a handed-over phone, an account switch) never
 * reads the first one's rows, and they go when that user's session ends.
 */
data class SessionScope(val server: ServerOrigin, val orgId: String, val userId: String)

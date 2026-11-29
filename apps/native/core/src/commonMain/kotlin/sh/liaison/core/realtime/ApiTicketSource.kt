// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi

/**
 * The socket's tickets from one server's API (P1C-4): `POST /api/auth/ws-ticket` with the
 * native headers and the bearer, through [LiaisonApi] (a 401 there refreshes the session
 * once and retries, single flight with every other call). Its failures become the socket's
 * states: an ended session is [RealtimeAuthLostException] (the socket stops), a 426 is
 * [WsTicketException] 426 (CLIENT_UPDATE_REQUIRED, terminal), any other refusal carries
 * its status and the envelope's `code` (org suspended, workspace expired, org moving).
 * No answer at all (offline) is thrown as it is: the socket backs off and retries.
 */
class ApiTicketSource(private val api: LiaisonApi) : TicketSource {
    override suspend fun ticket(forceRefresh: Boolean): String =
        try {
            if (forceRefresh) api.refreshAccessToken()
            api.createWsTicket().ticket
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError.SignedOut) {
            throw RealtimeAuthLostException()
        } catch (_: ApiError.ServerUpdateRequired) {
            // The server ended the session (it predates native mode): nothing to retry.
            throw RealtimeAuthLostException("the server has no native session mode")
        } catch (e: ApiError.ClientUpdateRequired) {
            throw WsTicketException(426, CLIENT_UPDATE_REQUIRED_CODE)
        } catch (e: ApiError.RateLimited) {
            throw WsTicketException(429)
        } catch (e: ApiError.Http) {
            throw WsTicketException(e.status, e.code)
        }

    companion object {
        const val CLIENT_UPDATE_REQUIRED_CODE: String = "client_update_required"
    }
}

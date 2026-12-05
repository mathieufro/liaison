// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ListMailProvidersDataItemConfigurationSource
import sh.liaison.core.contract.RemoveGoogleIntegrationData

/**
 * Mail settings' "Google credentials" section (`google-client`, the web's GoogleClientCard),
 * for an org admin: the read lines (where the workspace's Google client comes from and its
 * id's tail) and Remove behind a confirm. Setting or replacing the client (pasting a secret
 * from the Google console) stays on the server's own page: "Open in browser".
 */
class GoogleClientSectionClient(private val api: LiaisonApi) {
    @Throws(ApiError::class, CancellationException::class)
    suspend fun load(): GoogleClientSummary = GoogleClientSummary.of(api.getGoogleIntegration())

    /** Remove the workspace's own client (the server's default applies again, if any). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun remove(): GoogleClientSummary = GoogleClientSummary.of(api.removeGoogleIntegration())
}

/** What the section shows. Never a secret: [clientIdHint] is the id's tail (`...abc1234`). */
data class GoogleClientSummary(val source: GoogleClientSource, val clientIdHint: String?) {
    /** The source line's catalog key (web GoogleClientCard). */
    val sourceKey: String get() = source.key

    /** Remove is offered only for the workspace's own client. */
    val removable: Boolean get() = source == GoogleClientSource.WORKSPACE

    companion object {
        fun of(d: RemoveGoogleIntegrationData): GoogleClientSummary {
            val source = when {
                !d.configured -> GoogleClientSource.NONE
                d.configurationSource == ListMailProvidersDataItemConfigurationSource.ORG -> GoogleClientSource.WORKSPACE
                d.configurationSource == ListMailProvidersDataItemConfigurationSource.DEPLOYMENT -> GoogleClientSource.DEPLOYMENT
                else -> GoogleClientSource.NONE
            }
            return GoogleClientSummary(source, d.clientIdHint?.takeIf { source != GoogleClientSource.NONE })
        }
    }
}

enum class GoogleClientSource(val key: String) {
    WORKSPACE("mail.configuredForThisWorkspace"),
    DEPLOYMENT("mail.usingDeploymentDefault"),
    NONE("mail.setupRequired"),
}

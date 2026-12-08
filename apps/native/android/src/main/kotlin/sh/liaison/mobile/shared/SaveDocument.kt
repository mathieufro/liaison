// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.result.contract.ActivityResultContract

/**
 * The system's save dialog for one file, with its name AND its type. With a `*` type the
 * picker numbers a second copy after the extension ("quote.pdf (1)", which then opens as
 * nothing); with the file's own type it keeps the extension ("quote (1).pdf").
 */
class SaveDocument : ActivityResultContract<SaveDocument.Request, Uri?>() {
    class Request(val name: String, val mimeType: String)

    override fun createIntent(context: Context, input: Request): Intent = intentFor(input)

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? = intent?.takeIf { resultCode == Activity.RESULT_OK }?.data

    companion object {
        /** The create-document intent for [request]: a concrete type, never a wildcard. */
        fun intentFor(request: Request): Intent =
            Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(concreteType(request.mimeType))
                .putExtra(Intent.EXTRA_TITLE, request.name)

        /** [mimeType] when it names one type; else the generic binary type. */
        fun concreteType(mimeType: String): String {
            val t = mimeType.substringBefore(';').trim().lowercase()
            return if (t.isEmpty() || '*' in t || '/' !in t) "application/octet-stream" else t
        }
    }
}

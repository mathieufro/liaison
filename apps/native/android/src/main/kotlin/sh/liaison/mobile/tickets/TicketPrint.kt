// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import android.content.Context
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import java.io.File
import java.io.FileOutputStream
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.DownloadedFile

/**
 * Prints a ticket attachment: a PDF goes to the system print dialog as is; any other file
 * opens in its viewer app, which prints it (images, office documents).
 */
object TicketPrint {
    suspend fun print(context: Context, target: File, file: DownloadedFile): Boolean {
        if (file.mimeType != "application/pdf") return AttachmentFiles.open(context, target, file)
        val manager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager ?: return false
        manager.print(file.name, PdfAdapter(file), PrintAttributes.Builder().build())
        return true
    }

    private class PdfAdapter(private val file: DownloadedFile) : PrintDocumentAdapter() {
        override fun onLayout(old: PrintAttributes?, new: PrintAttributes?, cancel: CancellationSignal?, callback: LayoutResultCallback, extras: Bundle?) {
            if (cancel?.isCanceled == true) return callback.onLayoutCancelled()
            callback.onLayoutFinished(PrintDocumentInfo.Builder(file.name).setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).build(), true)
        }

        override fun onWrite(pages: Array<out PageRange>?, destination: ParcelFileDescriptor, cancel: CancellationSignal?, callback: WriteResultCallback) {
            try {
                FileOutputStream(destination.fileDescriptor).use { it.write(file.bytes) }
                callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
            } catch (e: java.io.IOException) {
                callback.onWriteFailed(e.message)
            }
        }
    }
}

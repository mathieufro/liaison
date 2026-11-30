// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.perf

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

/**
 * The seeded thread's pictures, served over plain http on the loopback so the app fetches
 * and decodes them the way it does a workspace's signed file links: a few 1200×900 JPEGs
 * (a phone photo's order of size), drawn once at start.
 */
object PerfImages {
    private const val COUNT = 6
    @Volatile private var port = 0
    private lateinit var images: List<ByteArray>

    fun base(): String = "http://127.0.0.1:$port/img"

    fun start() {
        if (port != 0) return
        images = (0 until COUNT).map { draw(it) }
        val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        port = server.localPort
        thread(name = "perf-images", isDaemon = true) {
            while (true) {
                val socket = server.accept()
                thread(isDaemon = true) {
                    socket.use { s ->
                        val line = s.getInputStream().bufferedReader().readLine().orEmpty()
                        val index = Regex("/img/(\\d+)").find(line)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                        val body = images[index % COUNT]
                        val out = s.getOutputStream()
                        out.write("HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        out.write(body)
                        out.flush()
                    }
                }
            }
        }
    }

    private fun draw(seed: Int): ByteArray {
        val bitmap = Bitmap.createBitmap(1200, 900, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.HSVToColor(floatArrayOf(seed * 57f % 360f, 0.35f, 0.85f)))
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        for (i in 0 until 40) {
            paint.color = Color.HSVToColor(floatArrayOf((seed * 57f + i * 13f) % 360f, 0.6f, 0.6f + (i % 4) * 0.1f))
            canvas.drawCircle((i * 97 % 1200).toFloat(), (i * 61 % 900).toFloat(), 40f + i * 3, paint)
        }
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray().also { bitmap.recycle() }
    }
}

// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.assist

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import java.io.File

/** The microphone through MediaRecorder: AAC in an MP4 file, 16 kHz mono (speech). */
class AndroidAudioCapture(private val context: Context) : AudioCapture {
    private var recorder: MediaRecorder? = null
    private var file: File? = null

    override fun start(file: File) {
        val r = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
        try {
            r.setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioSamplingRate(16_000)
            r.setAudioChannels(1)
            r.setAudioEncodingBitRate(32_000)
            r.setOutputFile(file.absolutePath)
            r.prepare()
            r.start()
        } catch (e: Exception) {
            r.release()
            file.delete()
            throw e
        }
        recorder = r
        this.file = file
    }

    override fun level(): Float = (recorder?.maxAmplitude ?: 0) / MAX_AMPLITUDE

    override fun stop() {
        val r = recorder ?: return
        recorder = null
        try {
            r.stop()
        } catch (_: RuntimeException) {
            // A take shorter than the encoder's first frame has nothing in it.
            file?.delete()
        } finally {
            r.release()
        }
    }

    override fun cancel() {
        val r = recorder ?: return
        recorder = null
        runCatching { r.stop() }
        r.release()
        file?.delete()
        file = null
    }

    private companion object {
        const val MAX_AMPLITUDE = 32_767f
    }
}

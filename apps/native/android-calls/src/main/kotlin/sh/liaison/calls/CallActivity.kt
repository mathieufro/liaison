// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.lang.ref.WeakReference

/**
 * The native call screen (spec C5): the incoming ring over the lock screen
 * (the notification's full-screen intent) and, once answered, the call's
 * controls (mute, speaker, camera, end). The web app shows the call too when
 * it is open; this screen is what a locked phone or a closed app shows.
 */
class CallActivity : Activity() {
    private lateinit var title: TextView
    private lateinit var status: TextView
    private lateinit var transcription: TextView
    private lateinit var answer: Button
    private lateinit var decline: Button
    private lateinit var mute: Button
    private lateinit var speaker: Button
    private lateinit var camera: Button
    private lateinit var end: Button
    private var pendingAnswer: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!CallEngine.installed) {
            finish()
            return
        }
        showOverLockScreen()
        setContentView(layout())
        current = WeakReference(this)
        handle(intent)
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
        render()
    }

    override fun onDestroy() {
        if (current?.get() === this) current = null
        super.onDestroy()
    }

    private fun handle(intent: Intent?) {
        if (intent?.action != ACTION_ANSWER) return
        val callId = intent.getStringExtra(EXTRA_CALL_ID) ?: return
        answerNow(callId)
    }

    private fun answerNow(callId: String) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingAnswer = callId
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
            return
        }
        CallEngine.answer(callId)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MIC) return
        val id = pendingAnswer ?: return
        pendingAnswer = null
        // Answer either way: without the microphone the call still hears the others.
        CallEngine.answer(id)
    }

    private fun showOverLockScreen() {
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun layout(): LinearLayout {
        val t = CallEngine.host().strings
        val pad = (24 * resources.displayMetrics.density).toInt()
        fun button(label: String, onClick: () -> Unit) = Button(this).apply {
            text = label
            isAllCaps = false
            setOnClickListener { onClick() }
        }
        title = TextView(this).apply { textSize = 28f; setTextColor(Color.WHITE); gravity = Gravity.CENTER }
        status = TextView(this).apply { textSize = 16f; setTextColor(Color.LTGRAY); gravity = Gravity.CENTER }
        transcription = TextView(this).apply { textSize = 14f; setTextColor(Color.LTGRAY); gravity = Gravity.CENTER }
        answer = button(t.answer) { (CallEngine.machineState() as? CallState.Ringing)?.let { answerNow(it.ring.callId) } }
        decline = button(t.decline) { (CallEngine.machineState() as? CallState.Ringing)?.let { CallEngine.decline(it.ring.callId) } }
        mute = button(t.mute) { CallEngine.setMicrophoneEnabled(!CallEngine.state.value.micEnabled) }
        speaker = button(t.speaker) { CallEngine.setSpeakerEnabled(!CallEngine.state.value.speakerOn) }
        camera = button(t.camera) { CallEngine.setCameraEnabled(!CallEngine.state.value.cameraEnabled) }
        end = button(t.hangUp) { CallEngine.leave() }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.rgb(0x11, 0x11, 0x13))
            for (v in listOf(title, status, transcription, answer, decline, mute, speaker, camera, end)) addView(v)
        }
    }

    internal fun render() {
        val t = CallEngine.host().strings
        val snap = CallEngine.state.value
        title.text = snap.callerName ?: t.ongoingCall
        status.text = when (snap.phase) {
            "ringing" -> t.incomingCall
            "connecting" -> t.connecting
            "connected" -> t.inCall
            "ended" -> when (snap.endReason) {
                EndReason.ANSWERED_ELSEWHERE -> t.answeredElsewhere
                EndReason.DECLINED -> t.declined
                EndReason.EXPIRED -> t.missed
                EndReason.FAILED -> snap.error ?: t.failed
                else -> t.ended
            }
            else -> ""
        }
        // The consent state stays visible on the locked phone too (ui:call-screen).
        val line = transcriptionLine(snap, t)
        transcription.text = line
        transcription.visibility = if (line.isEmpty()) View.GONE else View.VISIBLE
        val ringing = snap.phase == "ringing"
        val live = snap.phase == "connecting" || snap.phase == "connected"
        answer.visibility = if (ringing) View.VISIBLE else View.GONE
        decline.visibility = answer.visibility
        for (b in listOf(mute, speaker, camera, end)) b.visibility = if (live) View.VISIBLE else View.GONE
        mute.text = if (snap.micEnabled) t.mute else t.unmute
        speaker.text = if (snap.speakerOn) t.speakerOff else t.speaker
        camera.text = if (snap.cameraEnabled) t.cameraOff else t.camera
        val keyguard = getSystemService(android.app.KeyguardManager::class.java)
        val appScreen = CallEngine.host().appCallIntent(this)
        if (appScreen != null && handOffToApp(snap.phase, keyguard?.isKeyguardLocked == true, true)) {
            // Answered and unlocked: the call continues on the app's own call screen.
            startActivity(appScreen)
            finish()
            return
        }
        if (snap.phase == "ended" || snap.phase == "idle") {
            window.decorView.postDelayed({ if (!isFinishing) finish() }, 1_500)
        }
    }

    companion object {
        const val ACTION_ANSWER = "sh.liaison.calls.ANSWER"
        const val ACTION_SHOW = "sh.liaison.calls.SHOW"
        const val EXTRA_CALL_ID = "callId"
        private const val REQ_MIC = 7201
        private var current: WeakReference<CallActivity>? = null

        fun intent(context: Context, action: String, callId: String?): Intent =
            Intent(context, CallActivity::class.java)
                .setAction(action)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .apply { if (callId != null) putExtra(EXTRA_CALL_ID, callId) }

        /** The controller's state changed: redraw the screen if it is up. */
        fun refresh() {
            current?.get()?.let { a -> a.runOnUiThread { if (!a.isFinishing) a.render() } }
        }
    }
}

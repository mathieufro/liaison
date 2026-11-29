// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.content.Context
import android.os.Build
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Whether the notification prompt was already shown on this install (a setting, not a secret). */
interface PushPromptMemory {
    var asked: Boolean
}

class PrefsPushPromptMemory(context: Context) : PushPromptMemory {
    private val prefs = context.getSharedPreferences("liaison_settings", Context.MODE_PRIVATE)
    override var asked: Boolean
        get() = prefs.getBoolean(KEY, false)
        set(value) = prefs.edit().putBoolean(KEY, value).apply()

    private companion object {
        const val KEY = "pushPermissionAsked"
    }
}

/**
 * When the app asks for POST_NOTIFICATIONS (Android 13+; charter: never at launch, only
 * after the first sign-in, at a calm moment). The model reports what happens; [state]
 * says whether the prompt is [State.DUE]. Asked once per install: after a refusal the
 * user turns notifications on from You > Notifications (the system settings page).
 */
class PushPermissionGate(
    private val memory: PushPromptMemory,
    private val sdk: Int = Build.VERSION.SDK_INT,
    /** The permission is already granted (or notifications are on below Android 13). */
    private val granted: () -> Boolean,
) {
    enum class State {
        /** Below Android 13, already granted, or already asked: nothing to ask. */
        NOT_NEEDED,

        /** No server signed in yet: the prompt waits for the sign-in. */
        AWAITING_SIGN_IN,

        /** Signed in: waits for the first calm moment (Home loaded, nothing over it). */
        AWAITING_CALM_MOMENT,

        /** The shell shows the system prompt now, then calls [onAnswered]. */
        DUE,
    }

    private val _state = MutableStateFlow(initial())
    val state: StateFlow<State> = _state.asStateFlow()

    private fun needed(): Boolean = sdk >= TIRAMISU && !memory.asked && !granted()

    private fun initial(): State = if (needed()) State.AWAITING_SIGN_IN else State.NOT_NEEDED

    fun onSignedIn() {
        if (_state.value == State.AWAITING_SIGN_IN) _state.value = if (needed()) State.AWAITING_CALM_MOMENT else State.NOT_NEEDED
    }

    /** Back to onboarding before the prompt came: it waits for the next sign-in. */
    fun onSignedOut() {
        if (_state.value == State.AWAITING_CALM_MOMENT || _state.value == State.DUE) _state.value = State.AWAITING_SIGN_IN
    }

    /** The signed-in app is idle on its content (the model decides when). */
    fun onCalmMoment() {
        if (_state.value != State.AWAITING_CALM_MOMENT) return
        _state.value = if (needed()) State.DUE else State.NOT_NEEDED
    }

    /** The system prompt answered (either way): never asked again on this install. */
    fun onAnswered() {
        memory.asked = true
        _state.value = State.NOT_NEEDED
    }

    private companion object {
        const val TIRAMISU = 33
    }
}

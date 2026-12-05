package com.cameronstorer.finsuma.service

import android.os.Handler
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.common.Player
import com.cameronstorer.finsuma.util.Preferences

/**
 * Finsuma: smooth transitions while Auto DJ is on. ExoPlayer has no crossfade, so the end of
 * each song fades out and the next one fades in. Pausing, seeking or skipping puts the volume
 * straight back. Called from BaseMediaService on the main thread.
 */
object SmoothTransitions {
    private const val FADE_OUT_MS = 4000L
    private const val FADE_IN_MS = 1500L
    private const val STEP_MS = 100L
    private const val LOW = 0.1f

    private val handler = Handler(Looper.getMainLooper())
    private var fadedOut = false
    private var fadingIn = false
    private var fullVolume = 1f

    private fun enabled() = Preferences.isAutoDjEnabled() && Preferences.isAutoDjSmoothTransitions()

    /** Called about once a second while playing: start the fade out near the end of a song. */
    fun tick(player: Player) {
        if (fadedOut || !enabled() || !player.hasNextMediaItem()) return
        val duration = player.duration
        if (duration == C.TIME_UNSET || duration < 30_000L) return
        val remaining = duration - player.currentPosition
        if (remaining in 1..FADE_OUT_MS) {
            fadedOut = true
            fullVolume = player.volume.takeIf { it > LOW } ?: 1f
            ramp(player, player.volume, LOW, remaining)
        }
    }

    /** A new song started: fade it in after an automatic transition, else restore at once. */
    fun onTransition(player: Player, automatic: Boolean) {
        if (!fadedOut) return
        fadedOut = false
        if (automatic && enabled()) {
            fadingIn = true
            ramp(player, LOW, fullVolume, FADE_IN_MS)
        } else {
            fadedOut = true
            restore(player)
        }
    }

    /** Paused or seeked mid-fade: no fade, normal volume. */
    fun restore(player: Player) {
        if (!fadedOut && !fadingIn) return
        handler.removeCallbacksAndMessages(null)
        player.volume = fullVolume
        fadedOut = false
        fadingIn = false
    }

    private fun ramp(player: Player, from: Float, to: Float, durationMs: Long) {
        handler.removeCallbacksAndMessages(null)
        val steps = (durationMs / STEP_MS).coerceAtLeast(1)
        for (i in 1..steps) {
            handler.postDelayed({
                player.volume = from + (to - from) * i / steps
                if (i == steps) fadingIn = false
            }, i * STEP_MS)
        }
    }
}

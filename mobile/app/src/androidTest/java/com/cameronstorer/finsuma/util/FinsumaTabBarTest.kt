package com.cameronstorer.finsuma.util

import android.view.View
import android.widget.PopupMenu
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.cameronstorer.finsuma.R
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class FinsumaTabBarTest {
    @Test
    fun sortPopupsCheckOnlyTheSelectedRadio() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            val context = instrumentation.targetContext
            for (resource in listOf(R.menu.sort_playlist_popup_menu, R.menu.sort_song_popup_menu)) {
                val popup = PopupMenu(context, View(context))
                popup.menuInflater.inflate(resource, popup.menu)
                val ids = (0 until popup.menu.size()).map { popup.menu.getItem(it).itemId }
                for (selected in ids + listOf(null)) {
                    val fresh = PopupMenu(context, View(context))
                    fresh.menuInflater.inflate(resource, fresh.menu)
                    FinsumaTabBar.checkSort(fresh.menu, selected)
                    for (id in ids) {
                        assertEquals("Selected $selected, item $id", id == selected, fresh.menu.findItem(id).isChecked)
                    }
                }
            }
        }
    }
}

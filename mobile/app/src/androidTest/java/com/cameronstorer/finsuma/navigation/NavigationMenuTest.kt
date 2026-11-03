package com.cameronstorer.finsuma.navigation

import android.content.res.Configuration
import android.view.View
import android.widget.PopupMenu
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.cameronstorer.finsuma.R
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NavigationMenuTest {
    @Test
    fun bothOrientationsHaveTheSameTabs() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            val expected = listOf(R.id.homeFragment, R.id.playlistCatalogueFragment,
                R.id.tracksFragment, R.id.finsuma_library)
            for (orientation in listOf(Configuration.ORIENTATION_PORTRAIT, Configuration.ORIENTATION_LANDSCAPE)) {
                val config = Configuration(instrumentation.targetContext.resources.configuration)
                config.orientation = orientation
                val context = instrumentation.targetContext.createConfigurationContext(config)
                val popup = PopupMenu(context, View(context))
                popup.menuInflater.inflate(R.menu.bottom_nav_menu, popup.menu)
                assertEquals(expected, (0 until popup.menu.size()).map { popup.menu.getItem(it).itemId })
            }
        }
    }
}

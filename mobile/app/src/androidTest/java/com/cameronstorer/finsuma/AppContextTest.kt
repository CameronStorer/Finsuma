package com.cameronstorer.finsuma

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppContextTest {
    @Test
    fun songCacheUsesAttachedApplicationContext() {
        val application = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext
        assertSame(application, App.getInstance())
        assertEquals(application.filesDir, App.getInstance().filesDir)
    }
}

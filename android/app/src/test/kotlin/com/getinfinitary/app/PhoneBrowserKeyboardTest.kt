package com.getinfinitary.app

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The browser journey pressed Show keyboard right after Hide keyboard and no keyboard came: Android told the app of the
 * hide only after the second press, and the app took it for the person's own hide.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class PhoneBrowserKeyboardTest {
    @get:Rule val compose = createComposeRule()

    private var up by mutableStateOf(false)
    private var wanted by mutableStateOf(false)

    @Before fun screen() = compose.setContent { KeyboardLeaves(up, wanted) { wanted = false } }

    private fun then(change: () -> Unit) {
        change()
        compose.waitForIdle()
    }

    private fun shown() {
        then { wanted = true }
        then { up = true }
    }

    @Test fun showPressedBeforeTheHideIsHeardKeepsTheKeyboard() {
        shown()
        then { wanted = false }
        then { wanted = true }
        then { up = false }
        compose.mainClock.advanceTimeBy(600)
        then { up = true }
        compose.mainClock.advanceTimeBy(2 * KEYBOARD_RETURNS_MS)
        compose.waitForIdle()
        assertTrue("The last hide turned the keyboard off again", wanted)
    }

    @Test fun aKeyboardThePersonHidIsNoLongerWanted() {
        shown()
        then { up = false }
        assertFalse("The button still offers to hide a keyboard the person hid", wanted)
    }

    @Test fun aKeyboardThatNeverComesBackIsNoLongerWanted() {
        shown()
        then { wanted = false }
        then { wanted = true }
        then { up = false }
        compose.mainClock.advanceTimeBy(2 * KEYBOARD_RETURNS_MS)
        compose.waitForIdle()
        assertFalse("The button offers to hide a keyboard that never came", wanted)
    }
}

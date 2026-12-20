package com.getinfinitary.app

import android.app.Application
import android.view.KeyEvent
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The ask: on the Panels tab, after a tap inside a panel's page, one Back press leaves the app as it does before the tap
 * (`docs/android.md`, "Tasks, Activity and the record"). The tap puts the focus in the page's web view, and from there
 * Compose spent the first Back on moving the focus out to the workspace. Robolectric has no System WebView, so a plain
 * focusable view stands in for the page: Compose treats every view inside it the same. Around it sit the modifiers
 * `PhoneWorkspace` puts on itself for the keys, in its order.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class WorkspaceBackTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun oneBackLeavesTheAppWhileAViewInsideTheWorkspaceHoldsTheFocus() {
        lateinit var inside: View
        compose.setContent {
            val keys = remember { FocusRequester() }
            Column(Modifier.fillMaxSize().backLeavesPastAViewInside(LocalView.current, keys).focusRequester(keys).focusable()) {
                AndroidView({ View(it).apply { isFocusable = true; isFocusableInTouchMode = true }.also { view -> inside = view } }, Modifier.size(200.dp))
            }
        }
        compose.runOnIdle { assertTrue("The view inside takes the focus, as the page's web view does on a tap", inside.requestFocus() && inside.isFocused) }
        // The key goes in where the system delivers it, at the window's root, so it passes through Compose's focus.
        compose.runOnIdle {
            for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) inside.rootView.dispatchKeyEvent(KeyEvent(action, KeyEvent.KEYCODE_BACK))
        }
        compose.runOnIdle { assertTrue("One Back press leaves the app", compose.activity.isFinishing) }
    }
}

package com.getinfinitary.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.getinfinitary.kit.PhoneSignInAnswer
import com.getinfinitary.kit.PhoneSignInReturnListener
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.ServerSocket
import java.net.Socket
import java.util.Collections

/**
 * The sign-in's return read by the phone's own Android (docs/android.md, "Google in Settings"), for the defect where, on
 * Android 10 to 12, the listener failed as it read the browser's request: the kit called a JDK method that Android has
 * only from Android 13, so the browser got no answer and the return never reached the computer. The kit's JVM tests and
 * the Android 16 journeys both have that method. The `sign-in-return-android-10` part runs this on Android 10
 * (scripts/android-test-plan.ts, `OLDEST_API`). The Google journey reaches the listener the person's way, through
 * Settings, on Android 16 only; on the Android 10 emulator a press in its setup does not take, so this part goes to the
 * listener directly.
 */
@RunWith(AndroidJUnit4::class)
class SignInReturnOnDeviceTest {
    @Test fun theBrowsersReturnReachesTheComputer() = runBlocking {
        val handed = Collections.synchronizedList(mutableListOf<String>())
        val port = ServerSocket(0).use { it.localPort }
        val listener = PhoneSignInReturnListener.start(port) { path ->
            handed += path
            PhoneSignInAnswer(200, "<p>Signed in. You can close this page.</p>")
        }
        assertNotNull("The phone listens on its loopback address", listener)
        try {
            val answer = Socket("127.0.0.1", port).use { socket ->
                socket.soTimeout = 10_000
                val request = "GET /?code=4%2F0Ab&state=s1 HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nAccept: text/html\r\n\r\n"
                socket.getOutputStream().apply { write(request.toByteArray(Charsets.US_ASCII)); flush() }
                String(socket.getInputStream().readBytes(), Charsets.UTF_8)
            }
            assertEquals(listOf("/?code=4%2F0Ab&state=s1"), handed.toList())
            assertTrue(answer, answer.startsWith("HTTP/1.1 200 OK\r\n"))
        } finally {
            listener?.stop()
        }
    }
}

package app.mezzanine.client

import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    applyFullscreen()
    requestLocalNetworkAccess()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(AndroidBridge(), "MezzanineAndroid")
  }

  // Android shows the bars again after the keyboard, dialogs or switching apps; hide them once more.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) applyFullscreen()
  }

  private fun prefs() = getSharedPreferences("mezzanine", MODE_PRIVATE)

  /** Fullscreen is on unless the user turned it off. Kept on the device so it applies before the page loads. */
  private fun fullscreenEnabled() = prefs().getBoolean(FULLSCREEN_KEY, true)

  private fun applyFullscreen() {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (fullscreenEnabled()) {
      // Both bars. Android then spends the first edge swipe on showing them, so the back gesture takes two
      // swipes; the app's own buttons cover going back, so that's fine.
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  /** Called from the app's settings (window.MezzanineAndroid). */
  inner class AndroidBridge {
    @JavascriptInterface
    fun isFullscreen(): Boolean = fullscreenEnabled()

    /**
     * True when nothing but a small camera hole in the middle of the top edge (or no cutout) is up there,
     * so the page may use the strip beside it in fullscreen; the header's middle is empty at that height.
     */
    @JavascriptInterface
    fun topCutoutCentered(): Boolean {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
      @Suppress("DEPRECATION")
      val display = windowManager.defaultDisplay
      val cutout = display.cutout ?: return true
      val width = window.decorView.width.takeIf { it > 0 } ?: return false
      return cutout.boundingRects.filter { it.top <= 0 && !it.isEmpty }.all { rect ->
        rect.left >= width / 3 && rect.right <= width * 2 / 3
      }
    }

    @JavascriptInterface
    fun setFullscreen(enabled: Boolean) {
      prefs().edit().putBoolean(FULLSCREEN_KEY, enabled).apply()
      runOnUiThread { applyFullscreen() }
    }
  }

  /**
   * Android 17 (API 37) blocks connections to the local network unless the app holds
   * ACCESS_LOCAL_NETWORK. Local sync, and LLM / ComfyUI servers on the LAN, need it.
   */
  private fun requestLocalNetworkAccess() {
    if (Build.VERSION.SDK_INT < 37) return
    val permission = "android.permission.ACCESS_LOCAL_NETWORK"
    if (ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED) return
    ActivityCompat.requestPermissions(this, arrayOf(permission), LOCAL_NETWORK_REQUEST)
  }

  companion object {
    private const val LOCAL_NETWORK_REQUEST = 4732
    private const val FULLSCREEN_KEY = "fullscreen"
  }
}

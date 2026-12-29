package app.komori.reader

import android.content.Context
import android.media.AudioManager
import android.os.Bundle
import android.os.SystemClock
import android.view.ActionMode
import android.view.KeyEvent
import android.view.MotionEvent
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

/** Milliseconds a finger has been down before the page may move it; the page waits longer. */
private const val SETTLED = 80L

private val pageKeys = setOf(
  KeyEvent.KEYCODE_PAGE_UP,
  KeyEvent.KEYCODE_PAGE_DOWN,
  KeyEvent.KEYCODE_DPAD_UP,
  KeyEvent.KEYCODE_DPAD_DOWN,
  KeyEvent.KEYCODE_DPAD_LEFT,
  KeyEvent.KEYCODE_DPAD_RIGHT,
  KeyEvent.KEYCODE_SPACE,
)

class MainActivity : TauriActivity() {
  private var page: WebView? = null
  /** The one finger down, where it last was, until it lifts or another joins it. */
  private var press: MotionEvent? = null
  private var shiftX = 0f
  private var shiftY = 0f

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    page = webView
  }

  /**
   * The volume keys ask the page first: the Reader takes them to turn the page when its
   * setting is on. Any press it leaves changes the volume, as it does without Komori.
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val key = when (event.keyCode) {
      KeyEvent.KEYCODE_VOLUME_UP -> "up"
      KeyEvent.KEYCODE_VOLUME_DOWN -> "down"
      else -> null
    }
    val view = page
    // An e-reader's page buttons and a page turner send page and arrow keys. The page has
    // them only while it has focus, which it lacks until something is touched.
    if (key == null && view != null && event.keyCode in pageKeys && !view.hasFocus())
      view.requestFocusFromTouch()
    if (key == null || view == null) return super.dispatchKeyEvent(event)
    if (event.action == KeyEvent.ACTION_DOWN) {
      view.evaluateJavascript("window.komoriVolumeKey?.('$key') === true") { taken ->
        if (taken == "true") return@evaluateJavascript
        val audio = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audio.adjustSuggestedStreamVolume(
          if (key == "up") AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER,
          AudioManager.USE_DEFAULT_STREAM_TYPE,
          AudioManager.FLAG_SHOW_UI,
        )
      }
    }
    return true
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      shiftX = 0f
      shiftY = 0f
    }
    val ends = event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL
    press?.recycle()
    press = if (ends || event.pointerCount > 1) null else MotionEvent.obtain(event)
    if (shiftX == 0f && shiftY == 0f) return super.dispatchTouchEvent(event)
    val moved = MotionEvent.obtain(event)
    moved.offsetLocation(shiftX, shiftY)
    val taken = super.dispatchTouchEvent(moved)
    moved.recycle()
    return taken
  }

  /**
   * Moves the finger held down, for the page alone: its touch is cancelled and starts again at
   * the new place, so a long press selects from there. The finger's later moves and its lift
   * keep the same distance. A finger only just put down is another touch than the one meant.
   */
  fun movePress(x: Float, y: Float) {
    val held = press ?: return
    val now = SystemClock.uptimeMillis()
    if (shiftX != 0f || shiftY != 0f || now - held.downTime < SETTLED) return
    val again = MotionEvent.obtain(
      now, now, MotionEvent.ACTION_DOWN, held.x + x, held.y + y, held.pressure, held.size,
      held.metaState, held.xPrecision, held.yPrecision, held.deviceId, held.edgeFlags,
    )
    again.source = held.source
    val cancel = MotionEvent.obtain(held)
    cancel.action = MotionEvent.ACTION_CANCEL
    super.dispatchTouchEvent(cancel)
    cancel.recycle()
    shiftX = x
    shiftY = y
    super.dispatchTouchEvent(again)
    again.recycle()
  }

  /**
   * The book's selection shows Komori's toolbar, so Android's floating one is replaced by a
   * mode that shows nothing. Text fields and other text keep Android's.
   */
  override fun onWindowStartingActionMode(callback: ActionMode.Callback, type: Int): ActionMode? {
    if (type != ActionMode.TYPE_FLOATING || !BookSelection.own || currentFocus?.onCheckIsTextEditor() == true)
      return super.onWindowStartingActionMode(callback, type)
    val mode = QuietActionMode(this, callback)
    return if (callback.onCreateActionMode(mode, mode.menu)) mode else null
  }
}

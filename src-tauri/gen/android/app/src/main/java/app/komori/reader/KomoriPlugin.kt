package app.komori.reader

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import androidx.core.app.ActivityCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.Executors

@InvokeArg
class PickArgs {
  var multiple: Boolean = false
  /** Dictionary archives, read once to import, instead of books, whose permission is kept. */
  var dictionaries: Boolean = false
}

@InvokeArg
class DocumentArgs {
  lateinit var uri: String
}

@InvokeArg
class FolderArgs {
  var uri: String = ""
  var maxDepth: Int = 32
  var maxFiles: Int = 100_000
}

@InvokeArg
class LinkArgs {
  lateinit var url: String
}

@InvokeArg
class ApkArgs {
  lateinit var path: String
}

@InvokeArg
class AssetArgs {
  lateinit var path: String
}

@InvokeArg
class SystemBarsArgs {
  var shown: Boolean = true
}

@InvokeArg
class BarIconsArgs {
  var dark: Boolean = true
}

@InvokeArg
class CopyTextArgs {
  var text: String = ""
}

@InvokeArg
class BookSelectionArgs {
  var own: Boolean = false
}

@InvokeArg
class MovePressArgs {
  var x: Double = 0.0
  var y: Double = 0.0
}

@InvokeArg
class AnkiArgs {
  lateinit var action: String
}

@InvokeArg
class KeepArgs {
  var uris: List<String> = emptyList()
}

/**
 * Komori's own Android plugin, called only from the native core (`src-tauri/src/android.rs`).
 * Books are linked, never copied: the picker's read permission is kept, and each read opens the
 * original document read-only and hands its descriptor to the native core. Dictionary archives
 * are read the same way, once, without keeping their permission. A book folder keeps the read
 * permission of the folder picked, which reads every document under it. Anki cards go to
 * AnkiDroid.
 */
@TauriPlugin(permissions = [Permission(strings = [AnkiDroid.PERMISSION], alias = "ankidroid")])
class KomoriPlugin(private val activity: Activity) : Plugin(activity) {
  private var webView: WebView? = null
  private val ankiDroid by lazy { AnkiDroid(activity.applicationContext) }
  /** AnkiDroid answers off the main thread, one action at a time. */
  private val ankiWork = Executors.newSingleThreadExecutor()
  /** Book folders are listed off the main thread, one at a time. */
  private val folderWork = Executors.newSingleThreadExecutor()

  /**
   * Komori draws under the status bar, the display cutout and the gesture bar; the page keeps
   * its controls clear of them. Each change reaches it as a `komori-insets` event.
   */
  override fun load(webView: WebView) {
    super.load(webView)
    this.webView = webView
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val script = "window.dispatchEvent(new CustomEvent('komori-insets', { detail: ${cssInsets(insets)} }))"
      view.post { webView.evaluateJavascript(script, null) }
      ViewCompat.onApplyWindowInsets(view, insets)
    }
  }

  /** The current insets, in CSS pixels. */
  @Command
  fun insets(invoke: Invoke) {
    val view = webView
    val insets = view?.let { ViewCompat.getRootWindowInsets(it) }
    invoke.resolve(if (insets == null) JSObject() else cssInsets(insets))
  }

  /** Hides the status and navigation bars while reading; a swipe from an edge shows them. */
  @Command
  fun systemBars(invoke: Invoke) {
    val shown = invoke.parseArgs(SystemBarsArgs::class.java).shown
    activity.runOnUiThread {
      val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if (shown) controller.show(WindowInsetsCompat.Type.systemBars())
      else controller.hide(WindowInsetsCompat.Type.systemBars())
      invoke.resolve()
    }
  }

  /**
   * Draws the bars' icons dark over a light page and light over a dark one. Android picks them
   * from its own dark mode otherwise, whatever Komori's theme.
   */
  @Command
  fun systemBarIcons(invoke: Invoke) {
    val dark = invoke.parseArgs(BarIconsArgs::class.java).dark
    activity.runOnUiThread {
      val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
      controller.isAppearanceLightStatusBars = dark
      controller.isAppearanceLightNavigationBars = dark
      invoke.resolve()
    }
  }

  /** Whether a selection made now is the book's, which shows Komori's toolbar, not Android's. */
  @Command
  fun bookSelection(invoke: Invoke) {
    BookSelection.own = invoke.parseArgs(BookSelectionArgs::class.java).own
    invoke.resolve()
  }

  /** Moves the finger held on the page, so its long press selects the word it is on. */
  @Command
  fun movePress(invoke: Invoke) {
    val args = invoke.parseArgs(MovePressArgs::class.java)
    activity.runOnUiThread {
      (activity as? MainActivity)?.movePress(args.x.toFloat(), args.y.toFloat())
      invoke.resolve()
    }
  }

  /** The phone's name as its owner set it, for the PC's list of paired devices. */
  @Command
  fun deviceName(invoke: Invoke) {
    val name = Settings.Global.getString(activity.contentResolver, Settings.Global.DEVICE_NAME)
    val result = JSObject()
    result.put("name", name?.takeIf { it.isNotBlank() } ?: android.os.Build.MODEL)
    invoke.resolve(result)
  }

  /** Puts plain text on Android's clipboard, which the WebView's clipboard API may not write. */
  @Command
  fun copyText(invoke: Invoke) {
    val text = invoke.parseArgs(CopyTextArgs::class.java).text
    val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    clipboard.setPrimaryClip(ClipData.newPlainText("Komori", text))
    invoke.resolve()
  }

  /**
   * The bars' and cutout's insets as they are now, and `stable`, as they are with the bars
   * shown: the Reader lays the book out in the stable area, so hiding the bars moves nothing.
   */
  private fun cssInsets(insets: WindowInsetsCompat): JSObject {
    val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
    val shown = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val stable = Insets.max(insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars()), cutout)
    val density = activity.resources.displayMetrics.density
    fun css(sides: Insets) = JSObject().apply {
      put("top", (sides.top / density).toDouble())
      put("right", (sides.right / density).toDouble())
      put("bottom", (sides.bottom / density).toDouble())
      put("left", (sides.left / density).toDouble())
    }
    return css(shown).apply { put("stable", css(stable)) }
  }

  @Command
  fun pick(invoke: Invoke) {
    val args = invoke.parseArgs(PickArgs::class.java)
    // Many providers list EPUBs and ZIP archives as plain binary files.
    val types =
      if (args.dictionaries) arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream")
      else arrayOf("application/epub+zip", "application/octet-stream")
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "*/*"
      putExtra(Intent.EXTRA_MIME_TYPES, types)
      putExtra(Intent.EXTRA_ALLOW_MULTIPLE, args.multiple)
    }
    startActivityForResult(invoke, intent, if (args.dictionaries) "pickedArchives" else "picked")
  }

  @ActivityCallback
  fun picked(invoke: Invoke, result: ActivityResult) = resolvePicked(invoke, result, true)

  /** Dictionary archives keep no permission: the picker's grant lasts long enough to import them. */
  @ActivityCallback
  fun pickedArchives(invoke: Invoke, result: ActivityResult) = resolvePicked(invoke, result, false)

  private fun resolvePicked(invoke: Invoke, result: ActivityResult, keep: Boolean) {
    val data = result.data
    if (result.resultCode != Activity.RESULT_OK || data == null) {
      invoke.resolve(JSObject().apply { put("canceled", true) })
      return
    }
    val uris = mutableListOf<Uri>()
    val clip = data.clipData
    if (clip != null) {
      for (index in 0 until clip.itemCount) uris.add(clip.getItemAt(index).uri)
    } else {
      data.data?.let { uris.add(it) }
    }
    val documents = JSArray()
    for (uri in uris) {
      // A provider that cannot keep the permission is still read now; the book then shows as
      // missing after a restart, with Relink.
      if (keep) try {
        activity.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      } catch (_: SecurityException) {
      }
      documents.put(JSObject().apply {
        put("uri", uri.toString())
        put("name", displayName(uri))
      })
    }
    invoke.resolve(JSObject().apply {
      put("canceled", false)
      put("documents", documents)
    })
  }

  /** Android's folder picker for a book folder, whose read permission is kept. */
  @Command
  fun pickFolder(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "pickedFolder")
  }

  @ActivityCallback
  fun pickedFolder(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      invoke.resolve(JSObject().apply { put("canceled", true) })
      return
    }
    // A folder Komori cannot keep could not be checked again after a restart.
    try {
      activity.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
    } catch (error: SecurityException) {
      invoke.reject(error.message, "denied")
      return
    }
    invoke.resolve(JSObject().apply {
      put("canceled", false)
      put("uri", uri.toString())
    })
  }

  /**
   * A book folder's name as the reader knows it (the path on the phone's storage, otherwise
   * the provider's name for it) and whether it can be read: `available`, `missing` or
   * `unreadable`.
   */
  @Command
  fun folderInfo(invoke: Invoke) {
    val tree = Uri.parse(invoke.parseArgs(FolderArgs::class.java).uri)
    val treeId = try {
      DocumentsContract.getTreeDocumentId(tree)
    } catch (_: Exception) {
      null
    }
    val kept = activity.contentResolver.persistedUriPermissions.any {
      it.uri == tree && it.isReadPermission
    }
    var name: String? = null
    val availability = if (!kept || treeId == null) "unreadable" else try {
      activity.contentResolver.query(
        DocumentsContract.buildDocumentUriUsingTree(tree, treeId),
        arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
        null,
        null,
        null,
      )?.use { cursor ->
        if (cursor.moveToFirst()) {
          name = cursor.getString(0)
          "available"
        } else "missing"
      } ?: "missing"
    } catch (_: SecurityException) {
      "unreadable"
    } catch (_: Exception) {
      "missing"
    }
    val path = treeId?.substringAfter(':', "")
    val label = when {
      tree.authority == "com.android.externalstorage.documents" && !path.isNullOrEmpty() -> path
      !name.isNullOrEmpty() -> name!!
      else -> treeId ?: tree.toString()
    }
    invoke.resolve(JSObject().apply {
      put("label", label)
      put("availability", availability)
    })
  }

  /**
   * Every EPUB in a book folder and its subfolders, as `{ uri, name, size, modified }`, with
   * links under the folder's own permission. Rejected as `missing` or `denied` when the folder
   * cannot be read.
   */
  @Command
  fun listFolder(invoke: Invoke) {
    val args = invoke.parseArgs(FolderArgs::class.java)
    folderWork.execute {
      try {
        val tree = Uri.parse(args.uri)
        val files = JSArray()
        var count = 0
        val columns = arrayOf(
          DocumentsContract.Document.COLUMN_DOCUMENT_ID,
          DocumentsContract.Document.COLUMN_DISPLAY_NAME,
          DocumentsContract.Document.COLUMN_MIME_TYPE,
          DocumentsContract.Document.COLUMN_SIZE,
          DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
        fun walk(folder: String, depth: Int) {
          if (depth > args.maxDepth || count >= args.maxFiles) return
          val subfolders = mutableListOf<String>()
          val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder)
          activity.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
            while (cursor.moveToNext() && count < args.maxFiles) {
              val id = cursor.getString(0) ?: continue
              val name = cursor.getString(1) ?: continue
              if (cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) {
                subfolders.add(id)
              } else if (name.endsWith(".epub", ignoreCase = true)) {
                files.put(JSObject().apply {
                  put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString())
                  put("name", name)
                  put("size", if (cursor.isNull(3)) -1 else cursor.getLong(3))
                  put("modified", if (cursor.isNull(4)) 0 else cursor.getLong(4))
                })
                count++
              }
            }
          }
          for (subfolder in subfolders) walk(subfolder, depth + 1)
        }
        walk(DocumentsContract.getTreeDocumentId(tree), 0)
        invoke.resolve(JSObject().apply { put("files", files) })
      } catch (error: SecurityException) {
        invoke.reject(error.message, "denied")
      } catch (error: Exception) {
        invoke.reject(error.message, "missing")
      }
    }
  }

  @Command
  fun open(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentArgs::class.java)
    try {
      val descriptor = activity.contentResolver.openFileDescriptor(Uri.parse(args.uri), "r")
      if (descriptor == null) {
        invoke.reject("The document could not be opened.", "unreadable")
        return
      }
      invoke.resolve(JSObject().apply { put("fd", descriptor.detachFd()) })
    } catch (error: FileNotFoundException) {
      invoke.reject(error.message, "missing")
    } catch (error: SecurityException) {
      invoke.reject(error.message, "denied")
    } catch (error: Exception) {
      invoke.reject(error.message, "unreadable")
    }
  }

  /**
   * An asset the APK keeps uncompressed, such as an included Reader font: a descriptor of the APK
   * and where in it the asset is.
   */
  @Command
  fun openAsset(invoke: Invoke) {
    val args = invoke.parseArgs(AssetArgs::class.java)
    try {
      activity.assets.openFd(args.path).use { asset ->
        invoke.resolve(JSObject().apply {
          put("fd", ParcelFileDescriptor.dup(asset.fileDescriptor).detachFd())
          put("offset", asset.startOffset)
          put("length", asset.length)
        })
      }
    } catch (error: Exception) {
      invoke.reject(error.message, "missing")
    }
  }

  /** Gives back the permission of every document the catalog no longer links. */
  @Command
  fun keepOnly(invoke: Invoke) {
    val kept = invoke.parseArgs(KeepArgs::class.java).uris.toSet()
    for (permission in activity.contentResolver.persistedUriPermissions) {
      if (permission.uri.toString() in kept) continue
      try {
        activity.contentResolver.releasePersistableUriPermission(
          permission.uri,
          Intent.FLAG_GRANT_READ_URI_PERMISSION,
        )
      } catch (_: SecurityException) {
      }
    }
    invoke.resolve()
  }

  /** One AnkiConnect action, as `{ result }`, or rejected with why AnkiDroid could not answer. */
  @Command
  fun anki(invoke: Invoke) {
    val action = invoke.parseArgs(AnkiArgs::class.java).action
    val params = invoke.getArgs().optJSONObject("params") ?: JSObject()
    ankiWork.execute {
      try {
        invoke.resolve(JSObject().apply { put("result", ankiDroid.call(action, params)) })
      } catch (error: AnkiDroidException) {
        invoke.reject(error.message, error.code)
      } catch (error: Throwable) {
        // Every call is answered, or the native side would wait for it forever.
        invoke.reject(error.message, "unavailable")
      }
    }
  }

  /**
   * Asks for AnkiDroid's permission. Once Android no longer asks (denied twice), Komori's app
   * settings open instead, where it can still be allowed.
   */
  @Command
  fun ankiAllow(invoke: Invoke) {
    if (!ankiDroid.installed()) {
      invoke.reject("AnkiDroid is not installed.", "notInstalled")
      return
    }
    if (ankiDroid.allowed()) {
      invoke.resolve(JSObject().apply { put("allowed", true) })
      return
    }
    val saved = activity.getSharedPreferences("komori", Context.MODE_PRIVATE)
    if (saved.getBoolean("ankidroidAsked", false) &&
      !ActivityCompat.shouldShowRequestPermissionRationale(activity, AnkiDroid.PERMISSION)
    ) {
      activity.startActivity(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)),
      )
      invoke.resolve(JSObject().apply { put("allowed", false) })
      return
    }
    saved.edit().putBoolean("ankidroidAsked", true).apply()
    requestPermissionForAlias("ankidroid", invoke, "ankiAllowed")
  }

  @PermissionCallback
  fun ankiAllowed(invoke: Invoke) {
    invoke.resolve(JSObject().apply { put("allowed", ankiDroid.allowed()) })
  }

  /** AnkiDroid's page in the Play Store, or on the web without one. */
  @Command
  fun ankiStore(invoke: Invoke) {
    val page = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=${AnkiDroid.PACKAGE}"))
    try {
      activity.startActivity(page)
    } catch (_: Exception) {
      activity.startActivity(
        Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=${AnkiDroid.PACKAGE}")),
      )
    }
    invoke.resolve()
  }

  /** A web link from a book or a dictionary, in the browser; Rust has checked it is plain http(s). */
  @Command
  fun openLink(invoke: Invoke) {
    val url = invoke.parseArgs(LinkArgs::class.java).url
    val link = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
    try {
      activity.startActivity(link)
      invoke.resolve()
    } catch (_: ActivityNotFoundException) {
      invoke.reject("No app on this phone opens web links.")
    }
  }

  /**
   * Hands Komori's update APK, which Rust downloaded into the cache's `updates` folder and checked,
   * to Android's installer; Android asks before replacing Komori and refuses an APK signed with
   * another key. Until Komori may install apps, opens the setting that allows it instead and
   * answers `allowed: false`.
   */
  @Command
  fun installApk(invoke: Invoke) {
    val apk = File(invoke.parseArgs(ApkArgs::class.java).path).canonicalFile
    val updates = File(activity.cacheDir, "updates").canonicalFile
    if (apk.parentFile != updates || !apk.isFile) {
      invoke.reject("The update is not in Komori's updates folder.")
      return
    }
    if (!activity.packageManager.canRequestPackageInstalls()) {
      activity.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")),
      )
      invoke.resolve(JSObject().apply { put("allowed", false) })
      return
    }
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
    val install = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    try {
      activity.startActivity(install)
      invoke.resolve(JSObject().apply { put("allowed", true) })
    } catch (_: ActivityNotFoundException) {
      invoke.reject("Android's installer could not be opened.")
    }
  }

  /** Back from the Library leaves Komori as Android's own apps do: to the background. */
  @Command
  fun leave(invoke: Invoke) {
    invoke.resolve()
    activity.moveTaskToBack(true)
  }

  private fun displayName(uri: Uri): String {
    try {
      activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
          if (cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0)
        }
    } catch (_: Exception) {
    }
    return uri.lastPathSegment?.substringAfterLast('/') ?: "Untitled.epub"
  }
}

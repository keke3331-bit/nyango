package jp.nyango.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.IOException

class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSave: String? = null
    private var pendingStart = false
    @Volatile private var inForeground = false
    private var notifyId = 100

    private val pickFile = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        fileCallback?.onReceiveValue(uri?.let { arrayOf(it) })
        fileCallback = null
    }
    private val saveFile = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val text = pendingSave
        if (uri != null && text != null) {
            contentResolver.openOutputStream(uri)?.use { it.write(text.toByteArray()) }
            js("window.__nativeSaved && window.__nativeSaved(true)")
        }
        pendingSave = null
    }
    private val askPerms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (has(Manifest.permission.RECORD_AUDIO)) {
            if (pendingStart) startListenService()
        } else {
            js("window.__nativeStopped && window.__nativeStopped('denied')")
        }
        pendingStart = false
    }

    private fun has(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED
    private fun js(code: String) = runOnUiThread { web.evaluateJavascript(code, null) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ListenService.ensureChannels(this)
        web = WebView(this)
        setContentView(web)

        // 同梱したWeb画面を https://appassets.androidplatform.net/assets/www/ として配信
        val loader = WebViewAssetLoader.Builder().addPathHandler("/assets/", AssetHandler()).build()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
        }
        // 画面が裏に回っても解析を続ける
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == "appassets.androidplatform.net") return false
                try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (_: ActivityNotFoundException) {}
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(v: WebView, cb: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                pickFile.launch("*/*")
                return true
            }
        }
        web.addJavascriptInterface(Bridge(), "NyangoNative")

        AudioBus.onChunk = { b64 -> web.evaluateJavascript("window.__nativeChunk&&window.__nativeChunk('$b64')", null) }
        AudioBus.onStopped = { reason -> web.evaluateJavascript("window.__nativeStopped&&window.__nativeStopped('$reason')", null) }

        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    override fun onResume() { super.onResume(); inForeground = true }
    override fun onPause() { super.onPause(); inForeground = false } // web.onPause() は呼ばない（裏でも解析を続けるため）

    override fun onDestroy() {
        AudioBus.onChunk = null
        AudioBus.onStopped = null
        stopService(Intent(this, ListenService::class.java))
        web.destroy()
        super.onDestroy()
    }

    private fun startListenService() {
        ContextCompat.startForegroundService(this, Intent(this, ListenService::class.java))
    }

    /** アプリ内ファイルを正しい種類（wasm / js など）で返す */
    private inner class AssetHandler : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? = try {
            val ext = path.substringAfterLast('.', "").lowercase()
            val mime = when (ext) {
                "wasm" -> "application/wasm"
                "js", "mjs" -> "text/javascript"
                "json" -> "application/json"
                "html" -> "text/html"
                "tflite", "bin" -> "application/octet-stream"
                else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
            }
            WebResourceResponse(mime, if (mime.startsWith("text/") || ext == "json") "utf-8" else null, assets.open(path))
        } catch (e: IOException) { null }
    }

    /** Web画面から呼ぶネイティブ機能 */
    private inner class Bridge {
        @JavascriptInterface fun startListening(): String {
            val need = mutableListOf<String>()
            if (!has(Manifest.permission.RECORD_AUDIO)) need += Manifest.permission.RECORD_AUDIO
            if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) need += Manifest.permission.POST_NOTIFICATIONS
            return if (need.isEmpty()) {
                runOnUiThread { startListenService() }
                "ok"
            } else {
                pendingStart = true
                runOnUiThread { askPerms.launch(need.toTypedArray()) }
                "pending"
            }
        }

        @JavascriptInterface fun stopListening() {
            runOnUiThread { stopService(Intent(this@MainActivity, ListenService::class.java)) }
        }

        @JavascriptInterface fun isListening(): Boolean = AudioBus.running

        /** 画面を見ていないときだけ通知を出す */
        @JavascriptInterface fun notify(title: String, text: String) {
            if (inForeground) return
            if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) return
            val open = PendingIntent.getActivity(
                this@MainActivity, 0, Intent(this@MainActivity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            val n = NotificationCompat.Builder(this@MainActivity, ListenService.CH_CAT)
                .setSmallIcon(R.drawable.ic_stat_cat)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(open)
                .build()
            try { NotificationManagerCompat.from(this@MainActivity).notify(notifyId++, n) } catch (_: SecurityException) {}
        }

        @JavascriptInterface fun vibrate(ms: Int) {
            val v = getSystemService(Vibrator::class.java) ?: return
            v.vibrate(VibrationEffect.createOneShot(ms.toLong(), VibrationEffect.DEFAULT_AMPLITUDE))
        }

        @JavascriptInterface fun share(text: String) = runOnUiThread {
            val i = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
            startActivity(Intent.createChooser(i, "共有"))
        }

        @JavascriptInterface fun saveText(name: String, text: String) = runOnUiThread {
            pendingSave = text
            saveFile.launch(name)
        }

        @JavascriptInterface fun info(): String = JSONObject()
            .put("version", packageManager.getPackageInfo(packageName, 0).versionName)
            .toString()
    }
}

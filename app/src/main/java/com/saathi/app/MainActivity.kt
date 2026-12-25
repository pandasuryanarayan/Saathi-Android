package com.saathi.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowInsetsController
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * Single-activity host. All UI is rendered by the bundled web layer; this class creates
 * the WebView, wires up the native bridge, brokers the system file picker and SAF save
 * dialog, tracks network connectivity, and syncs system bar appearance with M3 themes.
 */
class MainActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var bridge: Bridge
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSaveContent: String? = null
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val nightMode = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        applySystemBars(
            if (nightMode) "#111413" else "#F4F7F5",
            if (nightMode) "#1E2322" else "#E8EDE9",
            !nightMode
        )

        web = WebView(this)
        setContentView(web)

        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.allowFileAccess = true
        s.allowContentAccess = true
        s.loadWithOverviewMode = true
        s.useWideViewPort = true
        s.cacheMode = WebSettings.LOAD_DEFAULT
        s.mediaPlaybackRequiresUserGesture = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        }

        web.webViewClient = WebViewClient()
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = filePathCallback
                return try {
                    val intent = fileChooserParams.createIntent()
                    intent.addCategory(Intent.CATEGORY_OPENABLE)
                    startActivityForResult(intent, FILE_PICK)
                    true
                } catch (_: Exception) {
                    fileCallback = null
                    false
                }
            }
        }
        web.setBackgroundColor(if (nightMode) Color.parseColor("#111413") else Color.parseColor("#F4F7F5"))

        bridge = Bridge(this, web)
        web.addJavascriptInterface(bridge, "Android")
        registerNetworkCallback()
        web.loadUrl("file:///android_asset/index.html")
    }

    fun applySystemBars(surfaceHex: String, navHex: String, isLight: Boolean) {
        runOnUiThread {
            try {
                val statusColor = Color.parseColor(surfaceHex)
                val navColor = Color.parseColor(navHex)
                window.statusBarColor = statusColor
                window.navigationBarColor = navColor
                if (::web.isInitialized) {
                    web.setBackgroundColor(statusColor)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val ctrl = window.insetsController
                    val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                    ctrl?.setSystemBarsAppearance(if (isLight) mask else 0, mask)
                } else {
                    @Suppress("DEPRECATION")
                    var flags = window.decorView.systemUiVisibility
                    @Suppress("DEPRECATION")
                    flags = if (isLight) {
                        flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    } else {
                        flags and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        @Suppress("DEPRECATION")
                        flags = if (isLight) {
                            flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
                        } else {
                            flags and View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR.inv()
                        }
                    }
                    @Suppress("DEPRECATION")
                    window.decorView.systemUiVisibility = flags
                }
            } catch (_: Exception) {
            }
        }
    }

    fun saveFile(text: String, filename: String, mime: String): Boolean {
        val cleanMime = mime.substringBefore(';').ifBlank { "text/plain" }
        val safeName = filename.ifBlank { "saathi-export.txt" }
        pendingSaveContent = text
        runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = cleanMime
                    putExtra(Intent.EXTRA_TITLE, safeName)
                }
                startActivityForResult(intent, SAVE_FILE)
            } catch (_: Exception) {
                pendingSaveContent = null
                try {
                    val share = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, text)
                    }
                    startActivity(Intent.createChooser(share, safeName))
                } catch (_: Exception) {
                }
            }
        }
        return true
    }

    private fun registerNetworkCallback() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            connectivityManager = cm
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    emitOnlineEvent("online")
                }

                override fun onLost(network: Network) {
                    emitOnlineEvent("offline")
                }

                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                    val connected = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    emitOnlineEvent(if (connected) "online" else "offline")
                }
            }
            networkCallback = cb
            val req = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            cm.registerNetworkCallback(req, cb)
        } catch (_: Exception) {
        }
    }

    private fun emitOnlineEvent(eventName: String) {
        if (!::web.isInitialized) return
        web.post {
            web.evaluateJavascript(
                "window.dispatchEvent(new Event('$eventName'))",
                null
            )
        }
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == FILE_PICK) {
            val cb = fileCallback
            fileCallback = null
            var result: Array<Uri>? = null
            if (resultCode == RESULT_OK && data != null) {
                val clip = data.clipData
                val single = data.data
                result = when {
                    clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
                    single != null -> arrayOf(single)
                    else -> null
                }
            }
            cb?.onReceiveValue(result)
            return
        }
        if (requestCode == SAVE_FILE) {
            val content = pendingSaveContent
            pendingSaveContent = null
            val uri = data?.data
            if (resultCode == RESULT_OK && uri != null && content != null) {
                Thread {
                    try {
                        contentResolver.openOutputStream(uri)?.use { out ->
                            out.write(content.toByteArray(Charsets.UTF_8))
                        }
                    } catch (_: Exception) {
                    }
                }.apply { isDaemon = true }.start()
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onBackPressed() {
        web.evaluateJavascript(
            "window.Saathi && window.Saathi.onBack ? String(window.Saathi.onBack()) : 'false'"
        ) { result ->
            val handled = result != null && result.contains("true")
            if (!handled) {
                @Suppress("DEPRECATION")
                super.onBackPressed()
            }
        }
    }

    override fun onDestroy() {
        try {
            networkCallback?.let { connectivityManager?.unregisterNetworkCallback(it) }
        } catch (_: Exception) {
        }
        bridge.shutdown()
        super.onDestroy()
    }

    private companion object {
        const val FILE_PICK = 1001
        const val SAVE_FILE = 1002
    }
}

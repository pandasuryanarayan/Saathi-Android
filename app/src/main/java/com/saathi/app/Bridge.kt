package com.saathi.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import org.json.JSONObject
import java.io.File

/**
 * Native bridge exposed to the web layer as `Android`.
 *
 * Responsibilities:
 *  - report the device system locale (so the app can follow the phone language);
 *  - persist small JSON blobs (conversations, settings) in app-private storage;
 *  - run HTTP requests, including streaming, because the web layer cannot reach
 *    arbitrary provider endpoints cross-origin;
 *  - clipboard / share helpers.
 */
class Bridge(private val activity: MainActivity, private val web: WebView) {

    private val http = HttpEngine(web)

    @JavascriptInterface
    fun systemLocale(): String {
        val loc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            activity.resources.configuration.locales[0]
        } else {
            @Suppress("DEPRECATION")
            activity.resources.configuration.locale
        }
        return loc.toString()
    }

    @JavascriptInterface
    fun readStore(key: String): String {
        return try {
            val f = File(activity.filesDir, "store/$key.json")
            if (f.exists()) f.readText() else ""
        } catch (e: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun writeStore(key: String, value: String) {
        try {
            val dir = File(activity.filesDir, "store")
            if (!dir.exists()) dir.mkdirs()
            File(dir, "$key.json").writeText(value)
        } catch (e: Exception) {
        }
    }

    @JavascriptInterface
    fun deleteStore(key: String) {
        try {
            File(activity.filesDir, "store/$key.json").delete()
        } catch (e: Exception) {
        }
    }

    @JavascriptInterface
    fun httpStart(
        callId: String,
        method: String,
        url: String,
        headersJson: String,
        body: String,
        stream: Boolean
    ) {
        http.start(callId, method, url, headersJson, body, stream)
    }

    @JavascriptInterface
    fun httpCancel(callId: String) {
        http.cancel(callId)
    }

    @JavascriptInterface
    fun copyText(text: String) {
        activity.runOnUiThread {
            try {
                val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("saathi", text))
                Toast.makeText(activity, "Copied", Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
            }
        }
    }

    @JavascriptInterface
    fun shareText(text: String) {
        activity.runOnUiThread {
            try {
                val i = Intent(Intent.ACTION_SEND)
                i.type = "text/plain"
                i.putExtra(Intent.EXTRA_TEXT, text)
                activity.startActivity(Intent.createChooser(i, "Share"))
            } catch (e: Exception) {
            }
        }
    }

    @JavascriptInterface
    fun toast(msg: String) {
        activity.runOnUiThread {
            Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show()
        }
    }

    fun shutdown() {
        http.shutdown()
    }
}

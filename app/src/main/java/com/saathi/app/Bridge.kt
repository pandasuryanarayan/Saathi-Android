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
import java.io.IOException

/**
 * Native bridge exposed to the web layer as `Android`.
 *
 * Responsibilities:
 *  - report the device system locale (so the app can follow the phone language);
 *  - persist JSON blobs (conversations, settings) atomically in app-private storage,
 *    reporting structured errors and storage usage stats;
 *  - run HTTP requests, including streaming, without browser CORS constraints;
 *  - report network connectivity status;
 *  - clipboard, share, SAF file save, and dynamic system bar helpers.
 */
class Bridge(private val activity: MainActivity, private val web: WebView) {

    private val http = HttpEngine(activity.applicationContext, web)

    private fun storeFile(key: String): File {
        val safe = key.replace(KEY_SANITIZE_RE, "_").ifBlank { "data" }
        val dir = File(activity.filesDir, "store")
        if (!dir.exists()) dir.mkdirs()
        return File(dir, "$safe.json")
    }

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
            val f = storeFile(key)
            if (f.exists()) f.readText(Charsets.UTF_8) else ""
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun writeStore(key: String, value: String): String {
        val res = JSONObject()
        return try {
            val target = storeFile(key)
            val tmp = File(target.parentFile, "${target.name}.tmp")
            tmp.writeText(value, Charsets.UTF_8)
            if (!tmp.renameTo(target)) {
                target.writeText(value, Charsets.UTF_8)
                tmp.delete()
            }
            res.put("ok", true).toString()
        } catch (e: IOException) {
            val msg = e.message.orEmpty()
            val quota = msg.contains("ENOSPC", ignoreCase = true) ||
                msg.contains("No space", ignoreCase = true) ||
                msg.contains("quota", ignoreCase = true)
            res.put("ok", false)
                .put("quota", quota)
                .put(
                    "error",
                    if (quota) "Device storage is full. Export older chats or free up space."
                    else "Could not save to device storage: $msg"
                )
                .toString()
        } catch (e: Exception) {
            res.put("ok", false)
                .put("quota", false)
                .put("error", e.message ?: "Could not save to device storage.")
                .toString()
        }
    }

    @JavascriptInterface
    fun deleteStore(key: String): String {
        val res = JSONObject()
        return try {
            val f = storeFile(key)
            if (f.exists()) f.delete()
            res.put("ok", true).toString()
        } catch (e: Exception) {
            res.put("ok", false)
                .put("error", e.message ?: "Delete failed")
                .toString()
        }
    }

    @JavascriptInterface
    fun storageStats(): String {
        return try {
            val dir = File(activity.filesDir, "store")
            val keys = JSONObject()
            var total = 0L
            if (dir.exists() && dir.isDirectory) {
                dir.listFiles()?.forEach { f ->
                    if (f.isFile && f.name.endsWith(".json")) {
                        val size = f.length()
                        total += size
                        keys.put(f.name.removeSuffix(".json"), size)
                    }
                }
            }
            val usable = try {
                activity.filesDir.usableSpace
            } catch (_: Exception) {
                0L
            }
            val limit = if (usable > 0L) (total + usable) else (50L * 1024L * 1024L)
            JSONObject()
                .put("ok", true)
                .put("totalBytes", total)
                .put("limitBytes", limit)
                .put("keys", keys)
                .toString()
        } catch (_: Exception) {
            JSONObject()
                .put("ok", false)
                .put("totalBytes", 0L)
                .put("limitBytes", 50L * 1024L * 1024L)
                .put("keys", JSONObject())
                .toString()
        }
    }

    @JavascriptInterface
    fun isOnline(): Boolean = http.isOnline()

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
            } catch (_: Exception) {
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
            } catch (_: Exception) {
            }
        }
    }

    @JavascriptInterface
    fun downloadFile(text: String, filename: String, mime: String): Boolean {
        return activity.saveFile(text, filename, mime)
    }

    @JavascriptInterface
    fun setSystemBars(surfaceHex: String, navHex: String, isLight: Boolean) {
        activity.applySystemBars(surfaceHex, navHex, isLight)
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

    private companion object {
        val KEY_SANITIZE_RE = Regex("[^a-zA-Z0-9_-]")
    }
}

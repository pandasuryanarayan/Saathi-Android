package com.saathi.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native HTTP engine. The web layer builds provider-specific requests (URL, headers,
 * body) and this class performs them directly without browser CORS restrictions,
 * streaming the raw response body back into the page one line at a time so
 * Server-Sent Events chat responses can be parsed in JS.
 *
 * Enforces explicit timeouts (45s streaming TTFB, 25s model fetch/test), suppresses
 * spurious errors on user cancellation, always resolves non-streaming callbacks,
 * and delivers structured status codes to:
 *   window.__saathiHttpStatus(callId, status)
 *   window.__saathiHttpChunk(callId, text)
 *   window.__saathiHttpDone(callId)
 *   window.__saathiHttpResult(callId, status, body)
 *   window.__saathiHttpError(callId, message, status)
 */
class HttpEngine(private val context: Context, private val web: WebView) {

    private class InFlight(
        @Volatile var conn: HttpURLConnection? = null,
        @Volatile var thread: Thread? = null,
        @Volatile var timeoutTask: ScheduledFuture<*>? = null,
        val cancelled: AtomicBoolean = AtomicBoolean(false),
        val timedOut: AtomicBoolean = AtomicBoolean(false),
        val finished: AtomicBoolean = AtomicBoolean(false)
    )

    private val entries = ConcurrentHashMap<String, InFlight>()
    private val scheduler = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "saathi-http-timer").apply { isDaemon = true }
    }

    fun isOnline(): Boolean {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val net = cm.activeNetwork ?: return false
                val caps = cm.getNetworkCapabilities(net) ?: return false
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            } else {
                @Suppress("DEPRECATION")
                cm.activeNetworkInfo?.isConnected == true
            }
        } catch (_: Exception) {
            true
        }
    }

    fun start(
        callId: String,
        method: String,
        url: String,
        headersJson: String,
        body: String,
        stream: Boolean
    ) {
        val cleanMethod = method.ifBlank { "GET" }.uppercase()
        if (url.isBlank() || !URL_RE.containsMatchIn(url)) {
            val msg = "Invalid endpoint URL. It must start with http:// or https://."
            if (stream) {
                emit("window.__saathiHttpError && window.__saathiHttpError(${js(callId)},${js(msg)},0)")
            } else {
                emit("window.__saathiHttpResult && window.__saathiHttpResult(${js(callId)},0,${js(msg)})")
            }
            return
        }

        val timeoutMs = if (stream) STREAM_TTFB_TIMEOUT_MS else FETCH_TIMEOUT_MS
        val entry = InFlight()
        entries[callId] = entry

        entry.timeoutTask = scheduler.schedule({
            if (entry.cancelled.get() || !entry.finished.compareAndSet(false, true)) return@schedule
            entry.timedOut.set(true)
            val secs = Math.round(timeoutMs / 1000.0).toInt()
            val msg = "Request timed out after ${secs}s. The endpoint took too long to respond."
            try {
                entry.conn?.disconnect()
            } catch (_: Exception) {
            }
            entry.thread?.interrupt()
            entries.remove(callId)
            if (stream) {
                emit("window.__saathiHttpError && window.__saathiHttpError(${js(callId)},${js(msg)},408)")
            } else {
                emit("window.__saathiHttpResult && window.__saathiHttpResult(${js(callId)},408,${js(msg)})")
            }
        }, timeoutMs, TimeUnit.MILLISECONDS)

        val t = Thread({
            var conn: HttpURLConnection? = null
            try {
                if (entry.cancelled.get() || entry.timedOut.get()) return@Thread
                conn = URL(url).openConnection() as HttpURLConnection
                entry.conn = conn
                conn.requestMethod = cleanMethod
                conn.connectTimeout = timeoutMs.toInt()
                conn.readTimeout = if (stream) STREAM_READ_TIMEOUT_MS else FETCH_TIMEOUT_MS.toInt()
                conn.doInput = true
                conn.instanceFollowRedirects = true

                if (headersJson.isNotBlank()) {
                    val headers = JSONObject(headersJson)
                    val keys = headers.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        conn.setRequestProperty(k, headers.getString(k))
                    }
                }

                if (body.isNotEmpty() && cleanMethod != "GET" && cleanMethod != "HEAD") {
                    conn.doOutput = true
                    conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }

                if (entry.cancelled.get() || entry.timedOut.get()) return@Thread
                val status = conn.responseCode
                val input = if (status in 200..299) conn.inputStream else conn.errorStream

                if (stream && status in 200..299) {
                    // Headers arrived: clear TTFB watchdog so long replies can stream freely.
                    entry.timeoutTask?.cancel(false)
                    if (entry.cancelled.get() || entry.timedOut.get()) return@Thread
                    emit("window.__saathiHttpStatus && window.__saathiHttpStatus(${js(callId)},$status)")
                    val reader = input?.bufferedReader(Charsets.UTF_8)
                    if (reader != null) {
                        while (!entry.cancelled.get() && !entry.timedOut.get()) {
                            val line = reader.readLine() ?: break
                            emit("window.__saathiHttpChunk && window.__saathiHttpChunk(${js(callId)},${js(line + "\n")})")
                        }
                    }
                    if (!entry.cancelled.get() && entry.finished.compareAndSet(false, true)) {
                        emit("window.__saathiHttpDone && window.__saathiHttpDone(${js(callId)})")
                    }
                } else {
                    val text = input?.bufferedReader(Charsets.UTF_8)?.readText() ?: ""
                    entry.timeoutTask?.cancel(false)
                    if (!entry.cancelled.get() && entry.finished.compareAndSet(false, true)) {
                        if (stream) {
                            val errMsg = extractErrorMessage(status, text)
                            emit("window.__saathiHttpError && window.__saathiHttpError(${js(callId)},${js(errMsg)},$status)")
                        } else {
                            emit("window.__saathiHttpResult && window.__saathiHttpResult(${js(callId)},$status,${js(text)})")
                        }
                    }
                }
            } catch (e: Exception) {
                entry.timeoutTask?.cancel(false)
                if (entry.cancelled.get() || entry.timedOut.get()) return@Thread
                if (entry.finished.compareAndSet(false, true)) {
                    val (errStatus, errMsg) = classifyException(e, timeoutMs)
                    if (stream) {
                        emit("window.__saathiHttpError && window.__saathiHttpError(${js(callId)},${js(errMsg)},$errStatus)")
                    } else {
                        emit("window.__saathiHttpResult && window.__saathiHttpResult(${js(callId)},$errStatus,${js(errMsg)})")
                    }
                }
            } finally {
                entry.timeoutTask?.cancel(false)
                try {
                    conn?.disconnect()
                } catch (_: Exception) {
                }
                entries.remove(callId)
            }
        }, "saathi-http-$callId")
        t.isDaemon = true
        entry.thread = t
        t.start()
    }

    fun cancel(callId: String) {
        val entry = entries.remove(callId) ?: return
        entry.cancelled.set(true)
        entry.finished.set(true)
        entry.timeoutTask?.cancel(false)
        Thread {
            try {
                entry.conn?.disconnect()
            } catch (_: Exception) {
            }
        }.apply { isDaemon = true }.start()
        entry.thread?.interrupt()
    }

    fun shutdown() {
        entries.keys.toList().forEach { cancel(it) }
        scheduler.shutdownNow()
    }

    private fun classifyException(e: Exception, timeoutMs: Long): Pair<Int, String> {
        val raw = e.message ?: e.toString()
        if (e is SocketTimeoutException || raw.contains("timed out", ignoreCase = true)) {
            val secs = Math.round(timeoutMs / 1000.0).toInt()
            return 408 to "Request timed out after ${secs}s. The endpoint took too long to respond."
        }
        if (!isOnline() || e is UnknownHostException) {
            if (!isOnline()) {
                return 0 to "You appear to be offline. Check your internet connection and try again."
            }
            return 0 to "Could not reach this endpoint ($raw). Check the Base URL and your connection."
        }
        return 0 to "Could not reach this endpoint. $raw"
    }

    private fun extractErrorMessage(status: Int, raw: String): String {
        val trimmed = raw.trim()
        try {
            if (trimmed.startsWith("[")) {
                val arr = JSONArray(trimmed)
                val first = arr.optJSONObject(0)?.optJSONObject("error")
                val msg = first?.optString("message").orEmpty().ifBlank { first?.optString("status").orEmpty() }
                if (msg.isNotBlank()) return msg
            } else if (trimmed.startsWith("{")) {
                val j = JSONObject(trimmed)
                val errObj = j.optJSONObject("error")
                if (errObj != null) {
                    val m = errObj.optString("message").ifBlank {
                        errObj.optString("status").ifBlank { errObj.optString("type") }
                    }
                    if (m.isNotBlank()) return m
                }
                val errStr = j.optString("error")
                if (errStr.isNotBlank() && !errStr.startsWith("{")) return errStr
                val msg = j.optString("message")
                if (msg.isNotBlank()) return msg
                val detail = j.optString("detail")
                if (detail.isNotBlank()) return detail
            }
        } catch (_: Exception) {
        }
        if (trimmed.isNotEmpty()) {
            val cleaned = if (HTML_RE.containsMatchIn(trimmed)) {
                trimmed
                    .replace(SCRIPT_STYLE_RE, " ")
                    .replace(TAG_RE, " ")
                    .replace(SPACE_RE, " ")
                    .trim()
                    .take(220)
            } else {
                trimmed.take(300)
            }
            if (cleaned.isNotBlank()) return cleaned
        }
        return httpLabel(status)
    }

    private fun httpLabel(status: Int): String {
        val label = when (status) {
            400 -> "Bad Request"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            408 -> "Request Timeout"
            413 -> "Payload Too Large"
            422 -> "Unprocessable Entity"
            429 -> "Too Many Requests"
            500 -> "Internal Server Error"
            502 -> "Bad Gateway"
            503 -> "Service Unavailable"
            504 -> "Gateway Timeout"
            else -> null
        }
        return if (label != null) "HTTP $status $label" else "HTTP $status"
    }

    private fun emit(code: String) {
        web.post { web.evaluateJavascript(code, null) }
    }

    /** Encode a Kotlin string as a safe JavaScript string literal. */
    private fun js(s: String): String {
        val sb = StringBuilder("\"")
        for (c in s) {
            when (c) {
                '\\' -> sb.append("\\\\")
                '"' -> sb.append("\\\"")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                '\u2028' -> sb.append("\\u2028")
                '\u2029' -> sb.append("\\u2029")
                else -> if (c.code < 0x20) sb.append(String.format("\\u%04x", c.code)) else sb.append(c)
            }
        }
        sb.append("\"")
        return sb.toString()
    }

    private companion object {
        const val STREAM_TTFB_TIMEOUT_MS = 45_000L
        const val FETCH_TIMEOUT_MS = 25_000L
        const val STREAM_READ_TIMEOUT_MS = 600_000
        val URL_RE = Regex("^https?://", RegexOption.IGNORE_CASE)
        val HTML_RE = Regex("<[a-z][\\s\\S]*>", RegexOption.IGNORE_CASE)
        val SCRIPT_STYLE_RE = Regex("<(script|style)[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE)
        val TAG_RE = Regex("<[^>]+>")
        val SPACE_RE = Regex("\\s+")
    }
}

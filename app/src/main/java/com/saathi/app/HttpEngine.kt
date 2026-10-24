package com.saathi.app

import android.webkit.WebView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/**
 * Generic HTTP engine. The web layer builds provider-specific requests (URL, headers,
 * body) and this class performs them, streaming the raw response body back into the
 * page one line at a time so Server-Sent-Events chat responses can be parsed in JS.
 *
 * Results are delivered through global callbacks defined by the web layer:
 *   window.__saathiHttpStatus(callId, status)
 *   window.__saathiHttpChunk(callId, text)
 *   window.__saathiHttpDone(callId)
 *   window.__saathiHttpResult(callId, status, body)
 *   window.__saathiHttpError(callId, message)
 */
class HttpEngine(private val web: WebView) {

    private val conns = ConcurrentHashMap<String, HttpURLConnection>()
    private val threads = ConcurrentHashMap<String, Thread>()

    fun start(
        callId: String,
        method: String,
        url: String,
        headersJson: String,
        body: String,
        stream: Boolean
    ) {
        val t = Thread {
            var conn: HttpURLConnection? = null
            try {
                conn = URL(url).openConnection() as HttpURLConnection
                conn.requestMethod = method
                conn.connectTimeout = 30000
                conn.readTimeout = 600000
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

                if (body.isNotEmpty() && method != "GET") {
                    conn.doOutput = true
                    conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }

                conns[callId] = conn
                val status = conn.responseCode
                val input = if (status in 200..299) conn.inputStream else conn.errorStream

                if (stream && status in 200..299) {
                    emit("window.__saathiHttpStatus(${js(callId)},$status)")
                    val reader = input?.bufferedReader(Charsets.UTF_8)
                    if (reader != null) {
                        while (true) {
                            val line = reader.readLine() ?: break
                            emit("window.__saathiHttpChunk(${js(callId)},${js(line + "\n")})")
                        }
                    }
                    emit("window.__saathiHttpDone(${js(callId)})")
                } else {
                    val text = input?.bufferedReader(Charsets.UTF_8)?.readText() ?: ""
                    emit("window.__saathiHttpResult(${js(callId)},$status,${js(text)})")
                }
            } catch (e: Exception) {
                emit("window.__saathiHttpError(${js(callId)},${js(e.message ?: e.toString())})")
            } finally {
                try {
                    conn?.disconnect()
                } catch (_: Exception) {
                }
                conns.remove(callId)
                threads.remove(callId)
            }
        }
        t.isDaemon = true
        threads[callId] = t
        t.start()
    }

    fun cancel(callId: String) {
        conns.remove(callId)?.disconnect()
        threads.remove(callId)?.interrupt()
    }

    fun shutdown() {
        conns.keys.toList().forEach { cancel(it) }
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
}

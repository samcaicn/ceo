package com.ceobuddy.app.data

import android.content.Context
import com.ceobuddy.app.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

/**
 * ceoSaas 移动端用户面客户端。唯一生产入口：管理后台 Pages 的 `/mobile/api`
 * （Pages Function → Service Binding MOBILE → ceosaas-mobile-api，重写为上游 `/api`）。
 *
 * 阻塞式 API：调用方负责切到 IO 线程（仓库层统一用 withContext(Dispatchers.IO)）。
 */
class ApiClient(
    context: Context,
    private val store: SessionStore = SessionStore(context),
) {

    sealed interface Result {
        data class Success(val code: Int, val body: JSONObject?) : Result
        data class Failure(val code: Int, val message: String) : Result
    }

    /** 401 时清空本地 token（与 H5 端行为一致）。 */
    var onUnauthorized: () -> Unit = {}

    // 云端 Pages/Worker 冷启动可达 10s+，连接建立窗口放宽到 15s，避免首次请求被误判为断网。
    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .writeTimeout(25, TimeUnit.SECONDS)
        .build()

    fun get(path: String): Result = request("GET", path, null, retryable = true)

    /**
     * 幂等写（设备注册：Mutex 串行 + 带 device_id 幂等）允许失败重投一次；
     * bind/sso/支付等非幂等写绝不重试，避免重复下单/重复绑号。
     */
    fun post(path: String, body: JSONObject? = null, retryable: Boolean = false): Result =
        request("POST", path, body, retryable)

    private fun request(method: String, path: String, body: JSONObject?, retryable: Boolean): Result {
        val first = execute(method, path, body)
        if (!retryable || !shouldRetry(first)) return first
        Thread.sleep(RETRY_DELAY_MS)
        return execute(method, path, body)
    }

    /** 仅瞬时故障才值得重投：断网/超时（NETWORK_ERROR）与服务端 5xx。 */
    private fun shouldRetry(result: Result): Boolean = when (result) {
        is Result.Failure -> result.code == NETWORK_ERROR || result.code >= 500
        is Result.Success -> false
    }

    private fun execute(method: String, path: String, body: JSONObject?): Result {
        val builder = Request.Builder().url(endpoint(path))
        builder.header("Accept", "application/json")
        store.token?.takeIf { it.isNotBlank() }?.let { builder.header("Authorization", "Bearer $it") }
        val (deviceId, deviceToken) = store.deviceHeaders()
        if (deviceId != null && deviceToken != null) {
            builder.header("X-Device-Id", deviceId)
            builder.header("X-Device-Token", deviceToken)
        }
        when {
            method == "GET" || method == "HEAD" -> builder.method(method, null)
            body != null -> {
                builder.header("Content-Type", "application/json; charset=utf-8")
                builder.method(method, body.toString().toRequestBody(JSON_MEDIA))
            }
            else -> builder.method(method, ByteArray(0).toRequestBody(null))
        }
        return try {
            http.newCall(builder.build()).execute().use { response ->
                val text = response.body?.string().orEmpty()
                val json = text.takeIf { it.isNotBlank() }?.let {
                    runCatching { JSONObject(it) }.getOrNull()
                }
                if (response.code == 401 && store.isLoggedIn) {
                    onUnauthorized()
                }
                if (response.isSuccessful) {
                    Result.Success(response.code, json)
                } else {
                    Result.Failure(response.code, json?.optString("message")?.takeIf { m -> m.isNotBlank() }
                        ?: "请求失败（HTTP ${response.code}）")
                }
            }
        } catch (e: SocketTimeoutException) {
            // 云端冷启动偶发十几秒无响应，与「断网」区分开，避免误导用户查网络。
            Result.Failure(NETWORK_ERROR, "服务器响应超时，请稍后重试")
        } catch (e: IOException) {
            Result.Failure(NETWORK_ERROR, "网络不可用，请检查连接后重试")
        } catch (e: Exception) {
            Result.Failure(UNKNOWN_ERROR, e.message ?: "请求异常")
        }
    }

    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
        const val NETWORK_ERROR = -1
        const val UNKNOWN_ERROR = -2

        /** 重投间隔：给冷启动实例留出就绪窗口，又不让用户等太久。 */
        private const val RETRY_DELAY_MS = 800L

        /** 端上最终请求地址：唯一入口 + 子路径，保证不会出现双斜杠。 */
        fun endpoint(path: String): String = BuildConfig.API_BASE.trimEnd('/') + path
    }
}

/** 请求体构造小工具，避免各处重复 JSON 拼接。 */
fun jsonBody(vararg pairs: Pair<String, Any?>): JSONObject {
    val obj = JSONObject()
    pairs.forEach { (k, v) ->
        if (v != null) obj.put(k, v)
    }
    return obj
}

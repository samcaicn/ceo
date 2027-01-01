package com.ceobuddy.app.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * 本机状态：会话令牌、设备凭证、收藏/最近使用、本地对话线程。
 *
 * 隐私口径：只存匿名 UUID 与云端签发的随机令牌；不上传 IMEI/MAC/OAID 原文。
 * 生产加固方向：令牌迁移到 Keystore 支撑的加密存储（当前为私有 SharedPreferences）。
 */
class SessionStore(context: Context) {

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // ---- 会话 ----

    var token: String?
        get() = prefs.getString(KEY_TOKEN, null)
        set(value) = prefs.edit().putStringOrNull(KEY_TOKEN, value).apply()

    val isLoggedIn: Boolean get() = !token.isNullOrEmpty()

    fun clearSession() {
        prefs.edit().remove(KEY_TOKEN).remove(KEY_BOUND_PHONE).apply()
    }

    /** 绑定手机号（登录后用于展示，如 138****0000）；退出登录一并清除。 */
    var boundPhone: String?
        get() = prefs.getString(KEY_BOUND_PHONE, null)
        set(value) = prefs.edit().putStringOrNull(KEY_BOUND_PHONE, value).apply()

    // ---- 设备身份 ----

    var deviceId: String?
        get() = prefs.getString(KEY_DEVICE_ID, null)
        set(value) = prefs.edit().putStringOrNull(KEY_DEVICE_ID, value).apply()

    var deviceToken: String?
        get() = prefs.getString(KEY_DEVICE_TOKEN, null)
        set(value) = prefs.edit().putStringOrNull(KEY_DEVICE_TOKEN, value).apply()

    var fingerprint: String?
        get() = prefs.getString(KEY_FINGERPRINT, null)
        set(value) = prefs.edit().putStringOrNull(KEY_FINGERPRINT, value).apply()

    /** 设备头必须成对出现；缺一则不带，由云端决定是否需要。 */
    fun deviceHeaders(): Pair<String?, String?> {
        val id = deviceId
        val token = deviceToken
        return if (id.isNullOrEmpty() || token.isNullOrEmpty()) null to null else id to token
    }

    // ---- 收藏 / 最近使用 ----

    fun favorites(): MutableList<String> = jsonList(KEY_FAVORITES)

    fun toggleFavorite(capabilityId: String): Boolean {
        val list = favorites()
        val added = if (list.contains(capabilityId)) {
            list.remove(capabilityId); false
        } else {
            list.add(capabilityId); true
        }
        saveList(KEY_FAVORITES, list)
        return added
    }

    fun recent(): MutableList<RecentItem> {
        val arr = JSONArray(prefs.getString(KEY_RECENT, "[]"))
        return MutableList(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            RecentItem(o.getString("id"), o.getString("name"), o.optLong("ts"))
        }
    }

    fun pushRecent(id: String, name: String) {
        val list = recent().filter { it.id != id }.toMutableList()
        list.add(0, RecentItem(id, name, System.currentTimeMillis()))
        while (list.size > 20) list.removeAt(list.size - 1)
        val arr = JSONArray()
        list.forEach { arr.put(JSONObject().put("id", it.id).put("name", it.name).put("ts", it.ts)) }
        prefs.edit().putString(KEY_RECENT, arr.toString()).apply()
    }

    fun clearLocalContent() {
        prefs.edit().remove(KEY_FAVORITES).remove(KEY_RECENT).remove(KEY_THREADS).apply()
    }

    // ---- 本地对话线程（会话端点未接入前的兜底） ----

    fun threads(): MutableMap<String, MutableList<LocalMessage>> {
        val root = JSONObject(prefs.getString(KEY_THREADS, null) ?: "{}")
        val out = mutableMapOf<String, MutableList<LocalMessage>>()
        for (key in root.keys()) {
            val arr = root.getJSONArray(key)
            out[key] = MutableList(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                LocalMessage(
                    id = o.getLong("id"),
                    role = if (o.optString("role") == "assistant") Role.ASSISTANT else Role.USER,
                    text = o.optString("text"),
                )
            }
        }
        return out
    }

    fun saveThread(capabilityId: String, messages: List<LocalMessage>) {
        val root = JSONObject(prefs.getString(KEY_THREADS, null) ?: "{}")
        val arr = JSONArray()
        messages.takeLast(MAX_THREAD_MESSAGES).forEach {
            arr.put(
                JSONObject()
                    .put("id", it.id)
                    .put("role", if (it.role == Role.ASSISTANT) "assistant" else "user")
                    .put("text", it.text),
            )
        }
        root.put(capabilityId.ifEmpty { "default" }, arr)
        prefs.edit().putString(KEY_THREADS, root.toString()).apply()
    }

    private fun jsonList(key: String): MutableList<String> {
        val arr = JSONArray(prefs.getString(key, "[]"))
        return MutableList(arr.length()) { i -> arr.getString(i) }
    }

    private fun saveList(key: String, list: List<String>) {
        val arr = JSONArray()
        list.forEach { arr.put(it) }
        prefs.edit().putString(key, arr.toString()).apply()
    }

    private fun android.content.SharedPreferences.Editor.putStringOrNull(key: String, value: String?) =
        if (value.isNullOrEmpty()) remove(key) else putString(key, value)

    data class RecentItem(val id: String, val name: String, val ts: Long)

    enum class Role { USER, ASSISTANT }

    data class LocalMessage(val id: Long, val role: Role, val text: String)

    companion object {
        private const val PREFS = "ceobuddy_state"
        private const val KEY_TOKEN = "token"
        private const val KEY_BOUND_PHONE = "bound_phone"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_DEVICE_TOKEN = "device_token"
        private const val KEY_FINGERPRINT = "fingerprint"
        private const val KEY_FAVORITES = "favorites"
        private const val KEY_RECENT = "recent"
        private const val KEY_THREADS = "threads"
        private const val MAX_THREAD_MESSAGES = 100
    }
}

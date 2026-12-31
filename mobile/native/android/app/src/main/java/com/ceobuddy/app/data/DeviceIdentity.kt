package com.ceobuddy.app.data

import android.content.Context
import android.os.Build
import java.security.MessageDigest
import java.util.UUID

/**
 * 设备身份：本机随机 UUID + 单向哈希指纹（不上传 IMEI/MAC/OAID 原文）。
 * 云端按 fingerprint 幂等返回 device_id，并签发 30 天设备令牌。
 */
object DeviceIdentity {

    private const val PREFS = "ceobuddy_device"
    private const val KEY_UUID = "uuid"
    private const val SALT = "ceobuddy-mobile-v1"

    data class Fingerprint(
        val uuid: String,
        val fingerprint: String,
        val platform: String,
        val model: String,
    )

    fun ensure(context: Context): Fingerprint {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val uuid = prefs.getString(KEY_UUID, null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString(KEY_UUID, it).apply()
        }
        val model = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(64)
        val raw = "$SALT|$uuid|android|$model"
        return Fingerprint(
            uuid = uuid,
            fingerprint = sha256Hex(raw),
            platform = "android",
            model = model,
        )
    }

    fun sha256Hex(value: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
}

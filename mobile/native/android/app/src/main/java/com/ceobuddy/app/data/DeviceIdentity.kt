package com.ceobuddy.app.data

import android.content.Context
import android.os.Build
import java.security.MessageDigest
import java.util.UUID

/**
 * 设备身份（ceoSaas 侧）：本机随机 UUID 作 localId，指纹只传单向哈希。
 *
 * 公式与盐遵循《设备指纹开发规范 v2》§5.1（mobile/app 同一口径）：
 *     fingerprint = sha256("${APP_SALT}|${platform}|${primary}")
 *     primary     = localId（原生端无 OAID 通道；OAID 仅 mobile/app 使用）
 *
 * 本地标识读取顺序：私有存储 → 跨卸载锚点 → 新生成；每次 ensure 都回写锚点。
 * 不上传 IMEI/MAC/OAID/ANDROID_ID 原文；机型只作为注册时的可选展示字段。
 */
object DeviceIdentity {

    private const val PREFS = "ceobuddy_device"
    private const val KEY_UUID = "uuid"

    /** ceoSaas 契约盐（规范 §5.1）。改动即为设备主键变更，须走评审与过渡。 */
    const val APP_SALT = "ceobuddy.device-fingerprint.v1"

    data class Fingerprint(
        val uuid: String,
        val fingerprint: String,
        val platform: String,
        val model: String,
    )

    fun ensure(context: Context): Fingerprint {
        val appContext = context.applicationContext
        val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val uuid = prefs.getString(KEY_UUID, null)
            ?: DeviceAnchor.readUuid(appContext)
            ?: UUID.randomUUID().toString().also { fresh ->
                prefs.edit().putString(KEY_UUID, fresh).apply()
                DeviceAnchor.writeUuid(appContext, fresh)
            }
        // 从锚点恢复的情况下补写私有存储，保证后续读取不走磁盘。
        if (!prefs.contains(KEY_UUID)) {
            prefs.edit().putString(KEY_UUID, uuid).apply()
        }
        DeviceAnchor.writeUuid(appContext, uuid)

        val model = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(64)
        return Fingerprint(
            uuid = uuid,
            fingerprint = sha256Hex("$APP_SALT|android|$uuid"),
            platform = "android",
            model = model,
        )
    }

    fun sha256Hex(value: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
}

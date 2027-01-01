package com.ceobuddy.app.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.charset.Charset

/**
 * 跨卸载存活的本机锚点（规范 §6.1）：只存 `{"device_id":"<uuid>"}`，不含 token/账号/硬件标识。
 *
 * Android 10+ 走 MediaStore 的 Download/CEOBuddy/ceobuddy-device.json（应用贡献的文件在卸载后保留）；
 * Android 9 及以下写公共 Download 目录（需 WRITE_EXTERNAL_STORAGE，清单里 maxSdkVersion=28）。
 * 任何失败都只是「新装」，不阻塞主流程。
 */
object DeviceAnchor {

    private const val FILE_NAME = "ceobuddy-device.json"
    private const val FOLDER_NAME = "CEOBuddy"
    private const val RELATIVE_DIR = "Download/$FOLDER_NAME"
    private val UTF8 = Charset.forName("UTF-8")

    /** 读本地 UUID；无锚点/不可读时返回 null（视为新装）。 */
    fun readUuid(context: Context): String? {
        return try {
            val source = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val uri = findAnchor(context) ?: return null
                val input = context.contentResolver.openInputStream(uri) ?: return null
                parse(read(input))
            } else {
                val file = legacyFile() ?: return null
                if (!file.exists()) return null
                parse(read(FileInputStream(file)))
            }
            source.optString("device_id").takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    /** 写锚点；私有存储仍是主副本，锚点只是卸载后的恢复来源。 */
    fun writeUuid(context: Context, uuid: String) {
        if (uuid.isEmpty()) return
        try {
            val output = JSONObject().put("device_id", uuid).toString()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val existing = findAnchor(context)
                if (existing != null) {
                    context.contentResolver.openOutputStream(existing, "wt")?.use { it.write(output.toByteArray(UTF8)) }
                    return
                }
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, FILE_NAME)
                    put(MediaStore.Downloads.MIME_TYPE, "application/json")
                    put(MediaStore.Downloads.RELATIVE_PATH, RELATIVE_DIR)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val inserted = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: return
                context.contentResolver.openOutputStream(inserted)?.use { it.write(output.toByteArray(UTF8)) }
                context.contentResolver.update(
                    inserted,
                    ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) },
                    null,
                    null,
                )
                return
            }
            val file = legacyFile() ?: return
            file.parentFile?.takeIf { !it.exists() }?.mkdirs()
            FileOutputStream(file).use { it.write(output.toByteArray(UTF8)) }
        } catch (_: Exception) {
            // best effort：锚点不可用时退回私有存储
        }
    }

    private fun legacyFile(): File? =
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            ?.let { File(it, "$FOLDER_NAME/$FILE_NAME") }

    /** 路径过滤很重要：用户可能在别的目录放同名文件。 */
    private fun findAnchor(context: Context): Uri? {
        var cursor: Cursor? = null
        return try {
            cursor = context.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.RELATIVE_PATH),
                MediaStore.MediaColumns.DISPLAY_NAME + "=?",
                arrayOf(FILE_NAME),
                null,
            ) ?: return null
            val idColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
            val pathColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.RELATIVE_PATH)
            while (cursor.moveToNext()) {
                val relativePath = cursor.getString(pathColumn) ?: continue
                if (relativePath.endsWith(FOLDER_NAME)) {
                    return Uri.withAppendedPath(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        cursor.getString(idColumn),
                    )
                }
            }
            null
        } catch (_: Exception) {
            null
        } finally {
            cursor?.close()
        }
    }

    private fun read(input: InputStream): String =
        input.use { stream -> stream.readBytes().toString(UTF8) }

    private fun parse(text: String): JSONObject = JSONObject(text)
}

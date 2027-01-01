package com.ceobuddy.app.update

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * 统一安卓热更 feed 的端侧实现（v1 原生；契约见 mobile/hotupdate/README.md）。
 *
 * 流程：拉 manifest + 验签 → 认领本端条目 → 按 ABI 选 APK → 下载并逐字节校验 sha256
 * → 拉起系统安装器。任何一步失败都只影响本次检查，不动用户数据。
 *
 * 覆盖安装能否成功由 Android 保证：新包必须与已装包同签名证书，否则系统直接拒绝。
 * 这里的 Ed25519 验签管的是「该不该下这个包」，不是「能不能装上」。
 */
class FeedUpdater private constructor(
    private val context: Context,
    private val appId: String,
    private val packageName: String,
    private val baseUrl: String,
) {
    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    /** 一次检查的结论。available=false 时 reason 用于日志/界面提示，不含敏感信息。 */
    data class CheckResult(
        val available: Boolean,
        val app: FeedApp?,
        val artifact: FeedArtifact?,
        val reason: String?,
    )

    suspend fun check(currentVersion: String): CheckResult = withContext(Dispatchers.IO) {
        val manifestBytes = try {
            fetch("$baseUrl/manifest.json") ?: return@withContext CheckResult(false, null, null, "manifest-unreachable")
        } catch (t: Throwable) {
            return@withContext CheckResult(false, null, null, "manifest-unreachable")
        }
        val signature = try {
            fetchText("$baseUrl/manifest.sig") ?: return@withContext CheckResult(false, null, null, "signature-missing")
        } catch (t: Throwable) {
            return@withContext CheckResult(false, null, null, "signature-missing")
        }
        if (!FeedSignature.verifyManifest(manifestBytes, signature)) {
            return@withContext CheckResult(false, null, null, "manifest-signature-mismatch")
        }
        val manifest = FeedManifestParser.parse(String(manifestBytes, Charsets.UTF_8))
            ?: return@withContext CheckResult(false, null, null, "manifest-invalid")

        val entry = manifest.app(appId)
            ?: return@withContext CheckResult(false, null, null, "no-entry")
        // packageName 是防串台的第二道锁：清单被换到别的源也不至于装错 App。
        if (entry.packageName.isNotEmpty() && entry.packageName != packageName) {
            return@withContext CheckResult(false, null, null, "package-mismatch")
        }
        if (compareVersions(entry.version, currentVersion) <= 0) {
            return@withContext CheckResult(false, entry, null, "up-to-date")
        }
        if (entry.minVersion != null && compareVersions(currentVersion, entry.minVersion) < 0) {
            return@withContext CheckResult(false, entry, null, "below-min")
        }
        val abis = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            Build.SUPPORTED_ABIS
        } else {
            arrayOf(Build.CPU_ABI)
        }
        val picked = manifest.pickArtifact(appId, abis)
            ?: return@withContext CheckResult(false, entry, null, "no-artifact")
        CheckResult(true, picked.first, picked.second, null)
    }

    /**
     * 下载 APK 到 cacheDir/feed-update/，边下边算 sha256。
     * 校验通过返回文件；不通过删除并抛 [SecurityException]（调用方不必再判）。
     */
    suspend fun download(
        artifact: FeedArtifact,
        onProgress: (Long, Long) -> Unit = { _, _ -> },
    ): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, DOWNLOAD_DIR).apply { mkdirs() }
        val dest = File(dir, artifact.url.substringAfterLast('/'))
        if (dest.exists()) dest.delete()

        val request = Request.Builder().url(artifact.url).header("Cache-Control", "no-store").build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw IllegalStateException("apk-http-${response.code}")
            val body = response.body ?: throw IllegalStateException("apk-empty-body")
            val digest = MessageDigest.getInstance("SHA-256")
            var written = 0L
            body.byteStream().use { input ->
                FileOutputStream(dest).use { output ->
                    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        digest.update(buffer, 0, read)
                        output.write(buffer, 0, read)
                        written += read
                        onProgress(written, body.contentLength())
                    }
                }
            }
            val actual = FeedSignature.toHexLower(digest.digest())
            if (actual != artifact.sha256) {
                dest.delete()
                throw SecurityException("apk-sha256-mismatch")
            }
            dest
        }
    }

    /** 拉起系统安装器。返回是否成功发起（用户仍需在系统界面确认）。 */
    fun install(apk: File): Boolean = try {
        val uri: Uri = FileProvider.getUriForFile(context, "$packageName.fileprovider", apk)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(context.packageManager) == null) {
            false
        } else {
            context.startActivity(intent)
            true
        }
    } catch (t: Throwable) {
        false
    }

    /** 是否可以请求安装未知来源应用（Android 8+ 的用户授权位）。 */
    fun canInstallPackages(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

    /**
     * 拉起系统「安装未知应用」授权页（跳到本应用自己的开关，比泛泛的应用详情更直接）。
     * 部分 ROM 不认这个 action，退回应用详情页兜底；失败返回 false。
     */
    fun requestInstallPermission(activity: Activity): Boolean = try {
        val details = Uri.parse("package:${activity.packageName}")
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, details)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(activity.packageManager) != null) {
            activity.startActivity(intent)
            true
        } else {
            val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, details)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(fallback)
            true
        }
    } catch (t: Throwable) {
        false
    }

    // ---- 本机状态：仅用于避免重复提示，与账号资产无关 ----

    /** 最近一次成功发起安装的目标版本；只用于避免重复提示，不参与任何账号逻辑。 */
    var installedVersionTag: String?
        get() = prefs.getString(KEY_INSTALLED_VERSION, null)
        set(value) = prefs.edit().putString(KEY_INSTALLED_VERSION, value).apply()

    private fun fetch(url: String): ByteArray? = fetchText(url)?.toByteArray(Charsets.UTF_8)

    private fun fetchText(url: String): String? {
        val request = Request.Builder().url(url).header("Cache-Control", "no-store").build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return null
            return response.body?.string()
        }
    }

    companion object {
        const val DEFAULT_BASE_URL = "https://ceobuddy-updates.pages.dev/android"
        const val DOWNLOAD_DIR = "feed-update"

        /** 本端在 feed 里的条目 id 与包名（包名同时是防串台校验）。 */
        const val APP_ID = "ceobuddy-v1"
        const val PACKAGE_NAME = "com.ceobuddy.app"

        private const val PREFS_NAME = "feed_update"
        private const val KEY_INSTALLED_VERSION = "installed_version"

        @Volatile
        private var instance: FeedUpdater? = null

        fun get(context: Context): FeedUpdater =
            instance ?: synchronized(this) {
                instance ?: FeedUpdater(
                    context.applicationContext,
                    APP_ID,
                    PACKAGE_NAME,
                    DEFAULT_BASE_URL,
                ).also { instance = it }
            }

        fun installedVersion(context: Context): String = try {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: ""
        } catch (t: Throwable) {
            ""
        }
    }
}

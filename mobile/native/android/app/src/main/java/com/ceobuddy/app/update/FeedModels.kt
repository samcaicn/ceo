package com.ceobuddy.app.update

import org.json.JSONObject

/**
 * 统一安卓热更 feed 的清单模型（契约见 mobile/hotupdate/README.md）。
 *
 * 一份 manifest 同时服务 v1 / v2：解析器[FeedManifestParser]只做结构解析，
 * 本端认领自己那条（[FeedManifest.app]）。不做任何「规范化」——签名覆盖的是
 * 服务端下发的原始字节，字节变了签名就废。
 */
object FeedManifestParser {
    const val FEED_ID = "ceobuddy-android"
    private val SHA256_HEX = Regex("^[0-9a-f]{64}$")

    fun parse(text: String): FeedManifest? {
        return try {
            val root = JSONObject(text)
            if (root.optString("feed") != FEED_ID) return null
            val appsJson = root.optJSONArray("apps") ?: return null
            val apps = ArrayList<FeedApp>(appsJson.length())
            for (i in 0 until appsJson.length()) {
                val item = appsJson.optJSONObject(i) ?: continue
                val id = item.optString("id").trim()
                val version = item.optString("version").trim()
                if (id.isEmpty() || version.isEmpty()) continue
                val artifactsJson = item.optJSONArray("artifacts") ?: continue
                val artifacts = ArrayList<FeedArtifact>(artifactsJson.length())
                for (j in 0 until artifactsJson.length()) {
                    val raw = artifactsJson.optJSONObject(j) ?: continue
                    val abi = raw.optString("abi").trim()
                    val url = raw.optString("url").trim()
                    val sha256 = raw.optString("sha256").trim().lowercase()
                    val size = raw.optLong("size", -1L)
                    if (abi.isEmpty() || url.isEmpty() || !SHA256_HEX.matches(sha256) || size < 0) continue
                    artifacts.add(FeedArtifact(abi, url, sha256, size))
                }
                if (artifacts.isEmpty()) continue
                val minVersion = item.optString("minVersion").trim().ifEmpty { null }
                apps.add(
                    FeedApp(
                        id = id,
                        packageName = item.optString("packageName").trim(),
                        version = version,
                        minVersion = minVersion,
                        force = item.optBoolean("force", false),
                        changelog = item.optString("changelog"),
                        artifacts = artifacts,
                    ),
                )
            }
            if (apps.isEmpty()) null else FeedManifest(root.optString("generatedAt"), apps)
        } catch (t: Throwable) {
            // 任何解析异常都按「清单不可用」处理：保持现状，不提示、不下载。
            null
        }
    }
}

data class FeedArtifact(
    val abi: String,
    val url: String,
    val sha256: String,
    val sizeBytes: Long,
)

data class FeedApp(
    val id: String,
    val packageName: String,
    val version: String,
    val minVersion: String?,
    val force: Boolean,
    val changelog: String,
    val artifacts: List<FeedArtifact>,
)

data class FeedManifest(
    val generatedAt: String,
    val apps: List<FeedApp>,
) {
    fun app(id: String): FeedApp? = apps.firstOrNull { it.id == id }

    /**
     * 本机 ABI 精确匹配优先，其次 universal，最后退回列表首个。
     * 清单是签名过的，信任其内容；找不到任何 artifact 才返回 null。
     */
    fun pickArtifact(appId: String, abis: Array<String>): Pair<FeedApp, FeedArtifact>? {
        val app = app(appId) ?: return null
        if (app.artifacts.isEmpty()) return null
        for (abi in abis) {
            app.artifacts.firstOrNull { it.abi == abi }?.let { return app to it }
        }
        app.artifacts.firstOrNull { it.abi == UNIVERSAL_ABI }?.let { return app to it }
        return app to app.artifacts.first()
    }

    companion object {
        const val UNIVERSAL_ABI = "universal"
    }
}

/** 点分数字串比较（与 H5 updater.ts 语义一致）："1.2.0" < "1.10.0"，缺位视为 0。 */
fun compareVersions(a: String, b: String): Int {
    val pa = a.trim().split('.').map { it.toIntOrNull() ?: 0 }
    val pb = b.trim().split('.').map { it.toIntOrNull() ?: 0 }
    val n = maxOf(pa.size, pb.size)
    for (i in 0 until n) {
        val diff = (pa.getOrElse(i) { 0 }) - (pb.getOrElse(i) { 0 })
        if (diff != 0) return if (diff > 0) 1 else -1
    }
    return 0
}

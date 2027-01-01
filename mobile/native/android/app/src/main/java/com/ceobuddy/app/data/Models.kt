package com.ceobuddy.app.data

import org.json.JSONArray
import org.json.JSONObject

/** 能力富媒体素材：字段名与 ceoSaas 目录的 `media_json` 契约一致（蛇形），缺省即不渲染。 */
data class DemoResultCard(val title: String, val detail: String?)

data class DemoScript(
    val question: String,
    val answer: String,
    val resultCard: DemoResultCard?,
)

data class MediaJson(
    val cover: String?,
    val demoGif: String?,
    val demoVideo: String?,
    val highlights: List<String>,
    val boundary: String?,
    val demoScript: DemoScript?,
)

data class Capability(
    val id: String,
    val name: String,
    val category: String,
    val description: String,
    val mediaJson: MediaJson?,
    val enabled: Boolean,
    val requiredRole: String?,
)

data class Organization(
    val id: String,
    val name: String,
    val role: String,
    /** active | applying（镜像 memberships / join_requests）。 */
    val status: String,
)

/** 额度视图：唯一事实源 billing quotas(free_msgs)，与后端 WalletDto 同口径（条数，不是金额）。 */
data class Wallet(val remainingMsgs: Int, val limitMsgs: Int, val usedMsgs: Int)

data class BootstrapPayload(
    val organizations: List<Organization>,
    val currentOrgId: String,
    val capabilities: List<Capability>,
    val wallet: Wallet,
)

object PayloadParser {

    fun bootstrap(root: JSONObject): BootstrapPayload {
        val orgs = mutableListOf<Organization>()
        val orgArr = root.optJSONArray("organizations") ?: JSONArray()
        for (i in 0 until orgArr.length()) {
            val item = orgArr.optJSONObject(i) ?: continue
            orgs += Organization(
                id = item.optString("id"),
                name = item.optString("name"),
                role = item.optString("role"),
                status = item.optString("status"),
            )
        }
        val caps = mutableListOf<Capability>()
        val capArr = root.optJSONArray("capabilities") ?: JSONArray()
        for (i in 0 until capArr.length()) {
            capArr.optJSONObject(i)?.let { caps += capability(it) }
        }
        val wallet = root.optJSONObject("wallet")
        return BootstrapPayload(
            organizations = orgs,
            currentOrgId = root.optString("currentOrgId"),
            capabilities = caps,
            wallet = Wallet(
                remainingMsgs = wallet?.optInt("remaining_msgs") ?: 0,
                limitMsgs = wallet?.optInt("limit_msgs") ?: 0,
                usedMsgs = wallet?.optInt("used_msgs") ?: 0,
            ),
        )
    }

    fun capability(item: JSONObject): Capability {
        val media = item.optJSONObject("media_json")
        return Capability(
            id = item.optString("id"),
            name = item.optString("name"),
            category = item.optString("category"),
            description = item.optString("description"),
            mediaJson = media?.let(::mediaJson),
            enabled = item.optBoolean("enabled", false),
            requiredRole = if (item.has("requiredRole") && !item.isNull("requiredRole")) {
                item.optString("requiredRole")
            } else {
                null
            },
        )
    }

    private fun mediaJson(obj: JSONObject): MediaJson {
        val script = obj.optJSONObject("demoScript")
        val card = script?.optJSONObject("resultCard")
        return MediaJson(
            cover = obj.optStringOrNull("cover"),
            demoGif = obj.optStringOrNull("demoGif"),
            demoVideo = obj.optStringOrNull("demoVideo"),
            highlights = buildList {
                val arr = obj.optJSONArray("highlights") ?: JSONArray()
                for (i in 0 until arr.length()) add(arr.optString(i))
            },
            boundary = obj.optStringOrNull("boundary"),
            demoScript = script?.let {
                DemoScript(
                    question = it.optString("question"),
                    answer = it.optString("answer"),
                    resultCard = card?.let { c ->
                        DemoResultCard(title = c.optString("title"), detail = c.optStringOrNull("detail"))
                    },
                )
            },
        )
    }

    private fun JSONObject.optStringOrNull(key: String): String? =
        if (has(key) && !isNull(key)) optString(key).takeIf { it.isNotEmpty() } else null
}

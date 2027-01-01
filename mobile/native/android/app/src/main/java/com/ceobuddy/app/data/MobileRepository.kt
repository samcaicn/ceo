package com.ceobuddy.app.data

import android.content.Context
import android.os.Build
import com.ceobuddy.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * 移动端用户面仓库：设备身份注册、启动数据、绑定/组织/能力/支付。
 * 网络异常时 bootstrap 回落到内置演示目录，保证大厅可逛（与 H5 端一致）。
 */
class MobileRepository(context: Context) {

    sealed interface Outcome<out T> {
        data class Ok<T>(val value: T) : Outcome<T>
        data class Err(val code: Int, val message: String) : Outcome<Nothing>
    }

    data class BootstrapResult(val payload: BootstrapPayload, val offline: Boolean)

    private val appContext = context.applicationContext
    private val store = SessionStore(appContext)
    private val api = ApiClient(appContext, store)

    init {
        api.onUnauthorized = { store.clearSession() }
    }

    val isLoggedIn: Boolean get() = store.isLoggedIn

    // ---- R0 设备身份 ----

    /**
     * 注册互斥：并发调用（启动预热 + 绑定前 + 大厅加载）串行化，避免重复注册与 409 竞态。
     * 注册幂等，串行后每次仍会拿到同一 device_id，行为等同「单一 flight 合并」。
     */
    private val deviceMutex = Mutex()

    suspend fun ensureDevice(): Outcome<Unit> = deviceMutex.withLock {
        withContext(Dispatchers.IO) { registerDeviceOnce() }
    }

    private fun registerDeviceOnce(): Outcome<Unit> {
        // 本机已有设备凭证（注册响应落盘）就不重复注册：注册接口虽幂等，但云端冷启动 RTT
        // 长达十几秒，bind/sso/切换组织前每次都白等一轮。凭证缺失时才真正注册。
        if (!store.deviceId.isNullOrBlank() && !store.deviceToken.isNullOrBlank()) {
            return Outcome.Ok(Unit)
        }
        val fp = DeviceIdentity.ensure(appContext)
        val base = jsonBody(
            "fingerprint" to fp.fingerprint,
            "platform" to fp.platform,
            "model" to fp.model,
        )
        val storedDeviceId = store.deviceId
        var body = base
        if (!storedDeviceId.isNullOrBlank()) {
            body = JSONObject(base.toString()).put("device_id", storedDeviceId)
        }
        return when (val r = api.post(ApiPaths.REGISTER_DEVICE, body, retryable = true)) {
            is ApiClient.Result.Success -> saveRegistration(r, fp.fingerprint)
            is ApiClient.Result.Failure -> {
                if (r.code == 409 && !storedDeviceId.isNullOrBlank()) {
                    // 设备标识冲突：清掉本地 id/token，去掉 device_id 重签一次，由指纹恢复原记录。
                    // 只重试一次，绝不递归触发注册 gate（规范 §8）。
                    store.deviceId = null
                    store.deviceToken = null
                    when (val retry = api.post(ApiPaths.REGISTER_DEVICE, base, retryable = true)) {
                        is ApiClient.Result.Success -> saveRegistration(retry, fp.fingerprint)
                        is ApiClient.Result.Failure -> Outcome.Err(retry.code, retry.message)
                    }
                } else {
                    Outcome.Err(r.code, r.message)
                }
            }
        }
    }

    private fun saveRegistration(r: ApiClient.Result.Success, fingerprint: String): Outcome<Unit> {
        val obj = r.body ?: JSONObject()
        val deviceId = obj.optString("device_id")
        val deviceToken = obj.optString("device_token")
        if (deviceId.isBlank() || deviceToken.isBlank()) {
            return Outcome.Err(r.code, "设备登记响应不完整")
        }
        store.deviceId = deviceId
        store.deviceToken = deviceToken
        store.fingerprint = fingerprint
        return Outcome.Ok(Unit)
    }

    // ---- R1 启动数据 ----

    suspend fun bootstrap(): BootstrapResult = withContext(Dispatchers.IO) {
        when (val r = api.get(ApiPaths.BOOTSTRAP)) {
            is ApiClient.Result.Success -> {
                val payload = r.body?.let(PayloadParser::bootstrap) ?: demoCatalog()
                BootstrapResult(payload, offline = false)
            }
            is ApiClient.Result.Failure ->
                if (r.code == ApiClient.NETWORK_ERROR) {
                    BootstrapResult(demoCatalog(), offline = true)
                } else {
                    // 401 等错误不回退游客视图（与契约一致）；界面提示后引导重新绑定。
                    throw IllegalStateException(r.message)
                }
        }
    }

    // ---- R2 / R3 身份 ----

    suspend fun bind(phone: String, code: String): Outcome<Unit> = withContext(Dispatchers.IO) {
        // 规范 §7.1：bind 无 token 也要先有设备凭证，云端才能把 did 写进会话令牌。
        (ensureDevice() as? Outcome.Err)?.let { return@withContext it }
        when (val r = api.post(ApiPaths.BIND, jsonBody("phone" to phone, "code" to code))) {
            is ApiClient.Result.Success -> {
                val token = r.body?.optString("token").orEmpty()
                if (token.isBlank()) return@withContext Outcome.Err(r.code, "绑定响应不完整")
                store.token = token
                store.boundPhone = phone
                Outcome.Ok(Unit)
            }
            is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
        }
    }

    /**
     * SSO 一键登录：手机号为必填（identity=by_phone）。云端按 persons.phone 归一到同一个人，
     * 缺号会被后端拒绝（400「请提供手机号完成绑定」），所以这里必须携带用户填写的手机号。
     */
    suspend fun sso(provider: String, phone: String): Outcome<Unit> = withContext(Dispatchers.IO) {
        (ensureDevice() as? Outcome.Err)?.let { return@withContext it }
        when (val r = api.post(ApiPaths.SSO, jsonBody("provider" to provider, "phone" to phone.trim()))) {
            is ApiClient.Result.Success -> {
                val token = r.body?.optString("token").orEmpty()
                if (token.isBlank()) return@withContext Outcome.Err(r.code, "登录响应不完整")
                store.token = token
                store.boundPhone = phone.trim()
                Outcome.Ok(Unit)
            }
            is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
        }
    }

    // ---- R4 / R5 分享码与组织 ----

    suspend fun generateShareCode(): Outcome<String> = withContext(Dispatchers.IO) {
        when (val r = api.post(ApiPaths.BINDING_CODES)) {
            is ApiClient.Result.Success ->
                Outcome.Ok(r.body?.optString("code")?.takeIf { it.isNotBlank() }
                    ?: return@withContext Outcome.Err(r.code, "铸码响应不完整"))
            is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
        }
    }

    suspend fun joinOrganization(code: String): Outcome<List<Organization>> =
        withContext(Dispatchers.IO) {
            when (val r = api.post(ApiPaths.JOIN, jsonBody("code" to code))) {
                is ApiClient.Result.Success -> {
                    val arr = r.body?.optJSONArray("organizations")
                    val orgs = buildList {
                        for (i in 0 until (arr?.length() ?: 0)) {
                            val o = arr!!.optJSONObject(i) ?: continue
                            add(
                                Organization(
                                    id = o.optString("id"),
                                    name = o.optString("name"),
                                    role = o.optString("role"),
                                    status = o.optString("status"),
                                ),
                            )
                        }
                    }
                    Outcome.Ok(orgs)
                }
                is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
            }
        }

    /**
     * 切换当前组织：服务端写 members.current_tenant_id，端上不留第二份归属。
     * 成功后由界面重新拉 bootstrap，组织与能力一律以云端为准。
     */
    suspend fun switchOrganization(tenantId: String): Outcome<SwitchResult> =
        withContext(Dispatchers.IO) {
            (ensureDevice() as? Outcome.Err)?.let { return@withContext it }
            when (
                val r = api.post(
                    ApiPaths.SWITCH_ORGANIZATION,
                    jsonBody("tenant_id" to tenantId),
                )
            ) {
                is ApiClient.Result.Success -> {
                    val body = r.body ?: JSONObject()
                    Outcome.Ok(
                        SwitchResult(
                            currentOrgId = body.optString("current_org_id").ifBlank {
                                body.optString("currentOrgId")
                            },
                            organizations = parseOrganizations(body.optJSONArray("organizations")),
                        ),
                    )
                }
                is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
            }
        }

    private fun parseOrganizations(arr: org.json.JSONArray?): List<Organization> {
        return buildList {
            for (i in 0 until (arr?.length() ?: 0)) {
                val o = arr!!.optJSONObject(i) ?: continue
                add(
                    Organization(
                        id = o.optString("id"),
                        name = o.optString("name"),
                        role = o.optString("role"),
                        status = o.optString("status"),
                    ),
                )
            }
        }
    }

    // ---- R6 开通 / 关闭能力 ----

    suspend fun setCapabilityEnabled(capabilityId: String, enabled: Boolean): Outcome<Unit> =
        withContext(Dispatchers.IO) {
            when (
                val r = api.post(
                    ApiPaths.TENANT_CAPABILITIES,
                    jsonBody("capability_id" to capabilityId, "enabled" to enabled),
                )
            ) {
                is ApiClient.Result.Success -> Outcome.Ok(Unit)
                is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
            }
        }

    // ---- R7 / R8 支付 ----

    suspend fun recharge(amountFen: Int, channel: String): Outcome<RechargeOrder> =
        withContext(Dispatchers.IO) {
            when (
                val r = api.post(
                    ApiPaths.RECHARGE,
                    jsonBody("amount_fen" to amountFen, "channel" to channel),
                )
            ) {
                is ApiClient.Result.Success -> {
                    val orderNo = r.body?.optString("order_no").orEmpty()
                    if (orderNo.isBlank()) {
                        return@withContext Outcome.Err(r.code, "下单响应不完整")
                    }
                    Outcome.Ok(RechargeOrder(orderNo, r.body?.optString("code_url").orEmpty()))
                }
                is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
            }
        }

    suspend fun orderStatus(orderNo: String): Outcome<Boolean> = withContext(Dispatchers.IO) {
        when (val r = api.get(ApiPaths.order(orderNo))) {
            is ApiClient.Result.Success -> Outcome.Ok(r.body?.optBoolean("paid") ?: false)
            is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
        }
    }

    // ---- 崩溃上报（诊断用，best-effort） ----

    /**
     * 把上次未捕获异常的堆栈原文上报到云端（版本/机型/系统信息随附）。
     * 任何失败都只返回 Err，由调用方忽略——上报绝不阻断启动。
     */
    suspend fun reportCrash(trace: String): Outcome<Unit> = withContext(Dispatchers.IO) {
        val body = jsonBody(
            "trace" to trace.take(MAX_TRACE_CHARS),
            "version_name" to BuildConfig.VERSION_NAME,
            "version_code" to BuildConfig.VERSION_CODE,
            "android_release" to Build.VERSION.RELEASE,
            "android_sdk" to Build.VERSION.SDK_INT,
            "manufacturer" to Build.MANUFACTURER,
            "model" to Build.MODEL,
        )
        when (val r = api.post(ApiPaths.CRASH_REPORT, body)) {
            is ApiClient.Result.Success -> Outcome.Ok(Unit)
            is ApiClient.Result.Failure -> Outcome.Err(r.code, r.message)
        }
    }

    // ---- 本机内容 ----

    fun favorites(): List<String> = store.favorites()

    fun toggleFavorite(capabilityId: String): Boolean = store.toggleFavorite(capabilityId)

    fun recent(): List<SessionStore.RecentItem> = store.recent()

    fun pushRecent(id: String, name: String) = store.pushRecent(id, name)

    fun clearLocalContent() = store.clearLocalContent()

    fun threads(): MutableMap<String, MutableList<SessionStore.LocalMessage>> = store.threads()

    fun saveThread(capabilityId: String, messages: List<SessionStore.LocalMessage>) =
        store.saveThread(capabilityId, messages)

    fun logout() = store.clearSession()

    /** 绑定的手机号原文（展示层自行脱敏）；未绑定为 null。 */
    fun boundPhone(): String? = store.boundPhone

    fun apiBase(): String = BuildConfig.API_BASE

    // ---- 演示回落 ----

    private fun demoCatalog(): BootstrapPayload {
        val text = appContext.assets.open("demo_catalog.json").bufferedReader().use { it.readText() }
        return PayloadParser.bootstrap(JSONObject(text))
    }

    data class RechargeOrder(val orderNo: String, val codeUrl: String)

    /** 切换组织回执：current_org_id 为蛇形（后端口径），organizations 为新的组织列表。 */
    data class SwitchResult(val currentOrgId: String, val organizations: List<Organization>)

    companion object {
        /** 单条堆栈上限：够定位，又不至于把后端列撑爆/被截断后丢失头部关键行。 */
        private const val MAX_TRACE_CHARS = 64 * 1024

        /** 身份卡展示用：13800000000 → 138****0000；非 11 位原样返回。 */
        fun maskPhone(phone: String?): String {
            val p = phone?.trim().orEmpty()
            return if (p.length == 11) "${p.take(3)}****${p.takeLast(4)}" else p.ifBlank { "已绑定" }
        }
    }
}

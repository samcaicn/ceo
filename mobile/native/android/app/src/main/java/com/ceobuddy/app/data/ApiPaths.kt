package com.ceobuddy.app.data

/**
 * 移动端用户面接口路径（对外统一入口下的子路径，见《ceoSaas接口需求_v1.md》§2）。
 * 单点登记，避免页面各自拼字符串导致契约漂移。R0-R9 + R5B 均已登记。
 */
object ApiPaths {
    const val BOOTSTRAP = "/mobile/bootstrap"
    const val REGISTER_DEVICE = "/devices/register"
    const val BIND = "/auth/bind"
    const val SSO = "/auth/sso"
    const val BINDING_CODES = "/binding_codes"
    const val JOIN = "/organizations/join"

    /** 切换当前组织：服务端写 members.current_tenant_id，本地不留第二份归属（与 H5 同口径）。 */
    const val SWITCH_ORGANIZATION = "/organizations/switch"
    const val TENANT_CAPABILITIES = "/tenant_capabilities"
    const val RECHARGE = "/pay/recharge"

    /**
     * 崩溃堆栈上报（诊断用）。与账号无关：只带版本/机型/系统信息 + 堆栈原文，
     * 端上 best-effort，失败不影响主流程。后端契约见
     * `mobile/native/patches/PR说明-ceosaas-mobile-crash-report.md`。
     */
    const val CRASH_REPORT = "/crash-reports"

    /** R8 查单：订单号做路径段编码，避免特殊字符破坏路径（空格按 RFC 3986 转 %20）。 */
    fun order(orderNo: String): String =
        "/pay/orders/" + java.net.URLEncoder.encode(orderNo.trim(), "UTF-8").replace("+", "%20")
}

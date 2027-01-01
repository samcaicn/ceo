package com.ceobuddy.app

import com.ceobuddy.app.data.ApiClient
import com.ceobuddy.app.data.ApiPaths
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 对外入口契约：唯一生产入口是 ceoSaas 管理后台 Pages 的 /mobile/api。
 * 接口需求文档 §1「Base URL」的单点守护，防止后续又散出第二个域名。
 */
class ApiContractTest {

    private val base = "https://ceosaas-admin.pages.dev/mobile/api"

    @Test
    fun productionBaseIsAdminPagesMobileApi() {
        assertEquals(base, BuildConfig.API_BASE)
        assertTrue(BuildConfig.API_BASE.startsWith("https://"))
        assertTrue(BuildConfig.API_BASE.endsWith("/mobile/api"))
    }

    /** R0-R8 调用地址必须全部拼在唯一入口之下（不含第二个域名/前缀）。 */
    @Test
    fun documentedEndpointsAreBuiltUnderSingleEntry() {
        assertEquals("$base/mobile/bootstrap", ApiClient.endpoint(ApiPaths.BOOTSTRAP))
        assertEquals("$base/devices/register", ApiClient.endpoint(ApiPaths.REGISTER_DEVICE))
        assertEquals("$base/auth/bind", ApiClient.endpoint(ApiPaths.BIND))
        assertEquals("$base/auth/sso", ApiClient.endpoint(ApiPaths.SSO))
        assertEquals("$base/binding_codes", ApiClient.endpoint(ApiPaths.BINDING_CODES))
        assertEquals("$base/organizations/join", ApiClient.endpoint(ApiPaths.JOIN))
        assertEquals("$base/organizations/switch", ApiClient.endpoint(ApiPaths.SWITCH_ORGANIZATION))
        assertEquals("$base/tenant_capabilities", ApiClient.endpoint(ApiPaths.TENANT_CAPABILITIES))
        assertEquals("$base/pay/recharge", ApiClient.endpoint(ApiPaths.RECHARGE))
    }

    /** 子路径契约快照：改动必须同步《ceoSaas接口需求_v1.md》与 admin Pages 转发补丁。 */
    @Test
    fun subPathContractIsStable() {
        assertEquals("/mobile/bootstrap", ApiPaths.BOOTSTRAP)
        assertEquals("/devices/register", ApiPaths.REGISTER_DEVICE)
        assertEquals("/auth/bind", ApiPaths.BIND)
        assertEquals("/auth/sso", ApiPaths.SSO)
        assertEquals("/binding_codes", ApiPaths.BINDING_CODES)
        assertEquals("/organizations/join", ApiPaths.JOIN)
        assertEquals("/organizations/switch", ApiPaths.SWITCH_ORGANIZATION)
        assertEquals("/tenant_capabilities", ApiPaths.TENANT_CAPABILITIES)
        assertEquals("/pay/recharge", ApiPaths.RECHARGE)
        assertTrue(ApiPaths.order("MT-1").startsWith("/pay/orders/"))
    }
}

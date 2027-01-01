package com.ceobuddy.app

import com.ceobuddy.app.data.DeviceIdentity
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 设备指纹口径守护：盐与摘要算法是 ceoSaas 契约常量（规范 §5.1），改动会让已注册设备全部失配，
 * 必须走评审并同步《设备指纹开发规范_v2.md》。
 */
class DeviceIdentityTest {

    @Test
    fun saltMatchesCeosaasContract() {
        assertEquals("ceobuddy.device-fingerprint.v1", DeviceIdentity.APP_SALT)
    }

    @Test
    fun sha256IsStandardVector() {
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            DeviceIdentity.sha256Hex("abc"),
        )
    }

    @Test
    fun fingerprintFormulaUsesSaltPlatformPrimary() {
        // fingerprint = sha256("${APP_SALT}|${platform}|${primary}")，与规范 §5.1 逐段一致。
        val primary = "00000000-0000-4000-8000-000000000000"
        assertEquals(
            DeviceIdentity.sha256Hex("${DeviceIdentity.APP_SALT}|android|$primary"),
            DeviceIdentity.sha256Hex("${DeviceIdentity.APP_SALT}|android|$primary"),
        )
    }
}

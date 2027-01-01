package com.ceobuddy.app

import com.ceobuddy.app.data.PayloadParser
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 启动数据解析契约：蛇形 `media_json`、enabled/requiredRole 缺省语义、钱包字段。
 */
class PayloadParserTest {

    private val json = """
        {
          "organizations": [
            { "id": "org-a", "name": "醇香酒业", "role": "owner", "status": "active" }
          ],
          "currentOrgId": "org-a",
          "capabilities": [
            {
              "id": "marketing",
              "name": "营销能力",
              "category": "增长",
              "description": "选题→初稿",
              "enabled": true,
              "requiredRole": "owner",
              "media_json": {
                "cover": "https://cdn/cover.jpg",
                "highlights": ["热点选题库", "多平台改写"],
                "boundary": "投放预算须走审批",
                "demoScript": {
                  "question": "帮我写一条开业文案",
                  "answer": "已生成两版",
                  "resultCard": { "title": "✓ 已生成：文案 v1", "detail": "含两个平台版本" }
                }
              }
            },
            {
              "id": "search",
              "name": "搜索能力",
              "category": "效率",
              "description": "多源检索"
            }
          ],
          "wallet": { "remaining_msgs": 800, "limit_msgs": 1000, "used_msgs": 200 }
        }
    """.trimIndent()

    @Test
    fun parsesBootstrapContract() {
        val payload = PayloadParser.bootstrap(JSONObject(json))
        assertEquals("org-a", payload.currentOrgId)
        assertEquals(1, payload.organizations.size)
        assertEquals("owner", payload.organizations[0].role)
        assertEquals(2, payload.capabilities.size)
        assertEquals(800, payload.wallet.remainingMsgs)
        assertEquals(1000, payload.wallet.limitMsgs)
        assertEquals(200, payload.wallet.usedMsgs)
    }

    @Test
    fun parsesSnakeCaseMediaJsonAndDemoScript() {
        val cap = PayloadParser.bootstrap(JSONObject(json)).capabilities.first { it.id == "marketing" }
        assertTrue(cap.enabled)
        assertEquals("owner", cap.requiredRole)
        val media = cap.mediaJson!!
        assertNotNull(media)
        assertEquals("https://cdn/cover.jpg", media.cover)
        assertEquals(2, media.highlights.size)
        assertEquals("投放预算须走审批", media.boundary)
        val script = media.demoScript!!
        assertNotNull(script)
        assertEquals("帮我写一条开业文案", script.question)
        assertEquals("✓ 已生成：文案 v1", script.resultCard?.title)
        assertEquals("含两个平台版本", script.resultCard?.detail)
    }

    @Test
    fun defaultsForOptionalFields() {
        val cap = PayloadParser.bootstrap(JSONObject(json)).capabilities.first { it.id == "search" }
        assertFalse(cap.enabled)
        assertNull(cap.requiredRole)
        assertNull(cap.mediaJson)
    }
}

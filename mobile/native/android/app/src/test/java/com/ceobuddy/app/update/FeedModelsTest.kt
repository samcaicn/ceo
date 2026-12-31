package com.ceobuddy.app.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 清单解析与 ABI/版本选择的契约测试（对应 mobile/hotupdate/README.md §2 / §4）。 */
class FeedModelsTest {

    private val manifestJson = """
        {
          "feed": "ceobuddy-android",
          "generatedAt": "2026-12-31T12:00:00.000Z",
          "apps": [
            {
              "id": "ceobuddy-v1",
              "packageName": "com.ceobuddy.app",
              "version": "0.1.1",
              "minVersion": "0.1.0",
              "force": false,
              "changelog": "修复若干问题",
              "artifacts": [
                { "abi": "arm64-v8a", "url": "https://cdn.example/a.apk",
                  "sha256": "1111111111111111111111111111111111111111111111111111111111111111", "size": 10 },
                { "abi": "armeabi-v7a", "url": "https://cdn.example/b.apk",
                  "sha256": "2222222222222222222222222222222222222222222222222222222222222222", "size": 20 }
              ]
            },
            {
              "id": "ceobuddy-v2",
              "packageName": "com.aiboss.app",
              "version": "2.1.0",
              "artifacts": [
                { "abi": "universal", "url": "https://cdn.example/u.apk",
                  "sha256": "3333333333333333333333333333333333333333333333333333333333333333", "size": 30 }
              ]
            }
          ]
        }
    """.trimIndent()

    @Test
    fun parsesValidManifest() {
        val parsed = FeedManifestParser.parse(manifestJson)
        assertNotNull(parsed)
        assertEquals("ceobuddy-android", FeedManifestParser.FEED_ID)
        assertEquals(2, parsed!!.apps.size)

        val v1 = parsed.app("ceobuddy-v1")
        assertNotNull(v1)
        assertEquals("0.1.1", v1!!.version)
        assertEquals("0.1.0", v1.minVersion)
        assertEquals(2, v1.artifacts.size)
        assertFalse(v1.force)

        val v2 = parsed.app("ceobuddy-v2")!!
        assertNull(v2.minVersion)
    }

    @Test
    fun rejectsWrongFeedId() {
        val wrong = manifestJson.replace("ceobuddy-android", "some-other-feed")
        assertNull(FeedManifestParser.parse(wrong))
    }

    @Test
    fun skipsEntriesWithBadArtifact() {
        val bad = manifestJson.replace(
            "1111111111111111111111111111111111111111111111111111111111111111",
            "not-hex",
        )
        val parsed = FeedManifestParser.parse(bad)!!
        // 只剩一个合法 artifact 的 v1 条目仍应保留，坏行被跳过
        val v1 = parsed.app("ceobuddy-v1")!!
        assertEquals(1, v1.artifacts.size)
        assertEquals("armeabi-v7a", v1.artifacts.first().abi)
    }

    @Test
    fun picksExactAbiThenUniversalThenFirst() {
        val parsed = FeedManifestParser.parse(manifestJson)!!

        val exact = parsed.pickArtifact("ceobuddy-v1", arrayOf("arm64-v8a", "armeabi-v7a"))
        assertEquals("arm64-v8a", exact!!.second.abi)

        val fallback = parsed.pickArtifact("ceobuddy-v2", arrayOf("arm64-v8a"))
        assertEquals("universal", fallback!!.second.abi)

        val unknownApp = parsed.pickArtifact("no-such-app", arrayOf("arm64-v8a"))
        assertNull(unknownApp)
    }

    @Test
    fun comparesDottedVersionsNumerically() {
        assertEquals(1, compareVersions("1.10.0", "1.2.0"))
        assertEquals(-1, compareVersions("0.1.0", "0.1.1"))
        assertEquals(0, compareVersions("1.2", "1.2.0"))
        assertTrue(compareVersions("2.0.0", "10.0.0") < 0)
    }
}

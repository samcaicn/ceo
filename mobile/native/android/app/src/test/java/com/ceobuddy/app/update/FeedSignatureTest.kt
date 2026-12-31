package com.ceobuddy.app.update

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.bouncycastle.util.encoders.Hex
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.MessageDigest
import java.util.Base64

/**
 * 验签契约测试。
 *
 * 前两条用 RFC 8032 §7.1 的公开向量（TEST 1 / TEST 2）——注意：这两条向量是
 * mobile/hotupdate/publish.mjs 的 `--self-test` 实算核对过的，别凭记忆改。
 */
class FeedSignatureTest {

    companion object {
        // RFC 8032 TEST 1
        private const val SEED_1 = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"
        private const val PUB_1 = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
        private const val SIG_1 =
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555" +
                "fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"

        // RFC 8032 TEST 2
        private const val SEED_2 = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"
        private const val PUB_2 = "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c"
        private const val MSG_2 = "72"
        private const val SIG_2 =
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da" +
                "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"

        private fun b64(hex: String): String =
            Base64.getEncoder().encodeToString(Hex.decode(hex))
    }

    @Test
    fun rfc8032Test1_emptyMessage() {
        assertTrue(
            FeedSignature.verify(
                Hex.decode(PUB_1),
                ByteArray(0),
                b64(SIG_1),
            ),
        )
    }

    @Test
    fun rfc8032Test2_oneByteMessage() {
        assertTrue(
            FeedSignature.verify(
                Hex.decode(PUB_2),
                Hex.decode(MSG_2),
                b64(SIG_2),
            ),
        )
    }

    /** 端到端：本地签名 → verifyManifest 通过；改动一个字节即失败。 */
    @Test
    fun signThenVerifyManifest() {
        val priv = Ed25519PrivateKeyParameters(Hex.decode(SEED_1), 0)
        val pub = priv.generatePublicKey().encoded

        val manifest = "{\n  \"feed\": \"ceobuddy-android\"\n}\n".toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(manifest)
        val signer = Ed25519Signer().apply {
            init(true, priv)
            update(digest, 0, digest.size)
        }
        val signature = Base64.getEncoder().encodeToString(signer.generateSignature())

        assertTrue(FeedSignature.verify(pub, digest, signature))

        val tampered = manifest.copyOf()
        tampered[tampered.size - 2] = 'X'.code.toByte()
        val tamperedDigest = MessageDigest.getInstance("SHA-256").digest(tampered)
        val verifier = Ed25519Signer().apply {
            init(false, Ed25519PublicKeyParameters(pub, 0))
            update(tamperedDigest, 0, tamperedDigest.size)
        }
        assertFalse(verifier.verifySignature(Base64.getDecoder().decode(signature)))
    }

    @Test
    fun wrongKeyIsRejected() {
        // 用 TEST 2 的公钥去验 TEST 1 的签名
        assertFalse(FeedSignature.verify(Hex.decode(PUB_2), ByteArray(0), b64(SIG_1)))
    }

    @Test
    fun malformedSignaturesAreRejected() {
        val pub = Hex.decode(PUB_1)
        val msg = ByteArray(0)
        assertFalse(FeedSignature.verify(pub, msg, "这不是 base64"))
        assertFalse(FeedSignature.verify(pub, msg, b64("00".repeat(63))))
        assertFalse(FeedSignature.verify(pub, msg, ""))
    }

    @Test
    fun sha256MatchesKnownVector() {
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            FeedSignature.sha256Hex("abc".toByteArray(Charsets.UTF_8)),
        )
    }

    @Test
    fun toHexLowerHandlesZeroAndHighBytes() {
        assertEquals("00ff0a", FeedSignature.toHexLower(byteArrayOf(0, -1, 10)))
    }
}

package com.ceobuddy.app.update

import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.bouncycastle.util.encoders.Hex
import java.security.MessageDigest
import java.util.Base64

/**
 * feed 验签（契约见 mobile/hotupdate/README.md §3）。
 *
 *   digest = SHA-256(manifest.json 原始字节)
 *   sig    = base64(Ed25519(priv, digest))      // 纯 Ed25519，消息就是这 32 字节摘要
 *
 * 与 WeAuto 更新签名同构：同一对密钥、同一个「先 SHA-256 再签摘要」的约定。
 * 用 BouncyCastle 的 lightweight API 而不是自己写椭圆曲线算术 —— 验签错一次就等于
 * 把恶意包当官方包下载。
 */
object FeedSignature {
    /**
     * 验签公钥（32 字节 hex），与 WeAuto UPDATER_VERIFY_KEY 同源。
     * 轮换密钥时必须同步：mobile-v2/flutter/lib/android_feed.dart 与 mobile/hotupdate/publish.mjs。
     */
    const val VERIFY_KEY_HEX = "51a16ab8efa4ca55173e739140150ca7daf70d95f0122e7925a7500ba4163393"

    /** 校验 manifest 是否由本钥签发；签名/长度/格式任一不对都返回 false（fail-closed）。 */
    fun verifyManifest(
        manifestBytes: ByteArray,
        signatureBase64: String,
        verifyKeyHex: String = VERIFY_KEY_HEX,
    ): Boolean {
        val digest = sha256(manifestBytes)
        return verify(Hex.decode(verifyKeyHex), digest, signatureBase64)
    }

    /** 通用验签入口：消息为原始字节（调用方自己决定要不要先哈希）。 */
    fun verify(publicKey: ByteArray, message: ByteArray, signatureBase64: String): Boolean {
        if (publicKey.size != 32) return false
        return try {
            val sig = Base64.getDecoder().decode(signatureBase64.trim())
            if (sig.size != 64) return false
            val signer = Ed25519Signer()
            signer.init(false, Ed25519PublicKeyParameters(publicKey, 0))
            signer.update(message, 0, message.size)
            signer.verifySignature(sig)
        } catch (t: Throwable) {
            false
        }
    }

    fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

    fun sha256Hex(bytes: ByteArray): String = Hex.toHexString(sha256(bytes))

    /** 逐字节转小写 hex（清单里的 sha256 一律小写，避免大小写歧义）。 */
    fun toHexLower(bytes: ByteArray): String {
        val out = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xff
            out.append("0123456789abcdef"[v ushr 4])
            out.append("0123456789abcdef"[v and 0x0f])
        }
        return out.toString()
    }
}

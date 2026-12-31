# CEOBuddy 原生客户端 R8 规则。okhttp/coil 自带 consumer proguard，无需重复声明。
-keepattributes Signature
-keepattributes *Annotation*
-dontwarn org.jetbrains.annotations.**

# 热更 feed 验签只用 org.bouncycastle.crypto.signers.Ed25519Signer 与
# org.bouncycastle.crypto.params.Ed25519*Parameters 这条窄路径（都是直接调用，
# R8 本就会保留）；dontwarn 是因为 bcprov 里大量可选平台相关类没有对应依赖。
-keep class org.bouncycastle.crypto.signers.Ed25519Signer { *; }
-keep class org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters { *; }
-keep class org.bouncycastle.crypto.params.Ed25519PublicKeyParameters { *; }
-dontwarn org.bouncycastle.**

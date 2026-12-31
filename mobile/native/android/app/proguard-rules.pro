# CEOBuddy 原生客户端 R8 规则。okhttp/coil 自带 consumer proguard，无需重复声明。
-keepattributes Signature
-keepattributes *Annotation*
-dontwarn org.jetbrains.annotations.**

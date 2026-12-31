# CEOBuddy 移动客户端（原生 Android）

CEOBuddy 移动版的**原生客户端**实现。产品形态不再以 WebView/H5 交付，端上性能与交互对标原生
应用（参考工程结构来自 `C:\d\android\jev-chat-jarvis`）。

## 1. 对外入口（唯一）

```
https://ceosaas-admin.pages.dev/mobile/api
```

调用链：

```
App ──HTTPS──> ceosaas-admin Pages ──/mobile/api/<path>──> Functions 薄转发
             ──Service Binding MOBILE──> Worker ceosaas-mobile-api ──/api/<path>
```

- 端上只认这一个 Base URL（`buildConfigField API_BASE`），不内置第二个域名；可用
  `-PceobuddyApiBase=<url>` 覆盖（仅用于联调/测试环境）。
- admin Pages 侧 `/mobile/api` 转发函数与 `MOBILE` binding 由补丁提供：
  `patches/ceosaas-admin-mobile-api-v1.patch`（需 ceoSaas 方评审并部署后，本端才能真实联调）。
- Workers 之间一律走 Service Binding，不经公网。

## 2. 技术栈与工程约定

| 项 | 选择 |
|---|---|
| 语言/UI | Kotlin + XML View（ViewBinding），不使用 Compose |
| 主题 | Material3 Dark（`Theme.CEOBuddy`） |
| 最低/目标 | minSdk 26，target/compileSdk 35 |
| 构建 | AGP 8.5.2、Kotlin 1.9.24、Gradle 8.9、JDK 17 |
| 网络 | OkHttp（阻塞 API，仓库层统一切 IO 协程） |
| 图片 | Coil |
| 异步 | Kotlin Coroutines |
| 端上存储 | SharedPreferences（token / 设备凭证 / 收藏 / 最近使用 / 本地会话） |

## 3. 工程结构

```
android/
├── settings.gradle.kts            # 仓库源与模块声明
├── build.gradle.kts               # AGP / Kotlin 插件版本
├── gradle.properties              # ceobuddyApiBase 默认值（可被 -P 覆盖）
└── app/
    ├── build.gradle.kts           # SDK 版本、BuildConfig.API_BASE、依赖、R8
    └── src/main/
        ├── AndroidManifest.xml
        ├── assets/demo_catalog.json        # 离线演示目录（网络异常回落）
        ├── java/com/ceobuddy/app/
        │   ├── App.kt                      # Application，repository 单例
        │   ├── MainActivity.kt             # 底部三页 + 对话入口
        │   ├── data/Models.kt              # BootstrapPayload 等契约模型 + 解析
        │   ├── data/ApiPaths.kt            # R0-R8 路径单点登记
        │   ├── data/ApiClient.kt           # OkHttp 封装、鉴权/设备头、错误语义
        │   ├── data/MobileRepository.kt    # 仓库层：设备注册、启动数据、绑定/组织/能力/支付
        │   ├── data/SessionStore.kt        # 本机状态
        │   ├── data/DeviceIdentity.kt      # UUID + SHA-256 单向指纹（不上传硬件标识原文）
        │   └── ui/{hall,detail,chat,mine}  # 大厅 / 详情 / 对话 / 我的
        └── res/                            # 布局、drawable、values、menu、mipmap
```

## 4. 接口契约落地情况

| 编号 | 端上调用 | 落地位置 | 备注 |
|---|---|---|---|
| R0 | `POST /devices/register` | `MobileRepository.ensureDevice()` | 幂等；409 冲突去 `device_id` 重签 |
| R1 | `GET /mobile/bootstrap` | `MobileRepository.bootstrap()` | 匿名只读；网络失败回落内置演示目录 |
| R2 | `POST /auth/bind` | `bind()` | 手机号+验证码 |
| R3 | `POST /auth/sso` | `sso()` | 微信等 provider |
| R4 | `POST /binding_codes` | `generateShareCode()` | 生成分享码并复制 |
| R5 | `POST /organizations/join` | `joinOrganization()` | 邀请码加入组织 |
| R6 | `POST /tenant_capabilities` | `setCapabilityEnabled()` | 详情页开通/关闭，乐观更新+失败回滚 |
| R7 | `POST /pay/recharge` | `recharge()` | 充值下单（金额单位：分） |
| R8 | `GET /pay/orders/{order_no}` | `orderStatus()` | 查单轮询 |
| — | 聊天会话 | **仅本地线程留档** | 移动后端暂无会话端点；界面明示「会话端点尚未接入」 |

所有路径集中在 `data/ApiPaths.kt`，并由单测 `ApiContractTest` 守护：Base URL 必须是 admin Pages
的 `/mobile/api`，且全部子路径都拼在该入口之下。

## 5. 构建与验证

前置工具链位于仓库 `.toolchain/`（已被 `.gitignore` 忽略，可按下列命令复现）：

```bash
# JDK 17（Amazon Corretto）
curl -L -o .toolchain/corretto17.zip https://corretto.aws/downloads/latest/amazon-corretto-17-x64-windows-jdk.zip
unzip .toolchain/corretto17.zip -d .toolchain/jdk17   # 目录名归一为 jdk17.0.21_1

# Android cmdline-tools + 平台组件
# 下载 commandlinetools-win-*_latest.zip，解压后把内层 cmdline-tools 改名为 latest，
# 再执行 sdkmanager：platform-tools;android-35 build-tools;35.0.0 platform-tools;37.0.3
```

日常命令（bash，仅 bash 有外网）：

```bash
cd mobile/native/android
export JAVA_HOME=/c/d/ceobuddy/.toolchain/jdk17/jdk17.0.21_1
export ANDROID_HOME=/c/d/ceobuddy/.toolchain/android-sdk
export GRADLE_USER_HOME=/c/d/ceobuddy/.toolchain/gradle-home
export PATH="$JAVA_HOME/bin:$PATH"

./gradlew testDebugUnitTest assembleDebug      # 单测 + debug APK
./gradlew lintDebug assembleRelease            # lint + release（未签名）
```

产物：`app/build/outputs/apk/debug/app-debug.apk`、`app/build/outputs/apk/release/app-release-unsigned.apk`。

最近一次验证结果：

| 检查 | 结果 |
|---|---|
| `testDebugUnitTest` | BUILD SUCCESSFUL，6 用例 0 失败（PayloadParser 3 + ApiContract 3） |
| `assembleDebug` | BUILD SUCCESSFUL，APK ≈ 7.1 MB |
| `lintDebug` | 0 error / 42 warning（多为 NotifyDataSetChanged、DataExtractionRules 类提示） |
| `assembleRelease` | BUILD SUCCESSFUL（R8，未签名，≈ 2.0 MB） |

## 6. 当前状态与未决事项

- **未完成真机/模拟器联调**：本机无可用模拟器与真机；且 admin Pages `/mobile/api` 尚未部署，
  端上目前只能走到离线演示回落。部署后可先用 `-PceobuddyApiBase=` 指向联调环境验证。
- **签名与发布**：release 未配置签名（需要 keystore 环境变量或 `SIGNING_*`，参考 jev 工程约定）。
- **H5 旧版**：`mobile/app`（uni-app）退役路线与已装机 1.3.0 的处置见
  [H5退役与旧版处置.md](H5退役与旧版处置.md)。
- **后端交付**：接口字段级契约见 [`../ceoSaas接口需求_v1.md`](../ceoSaas接口需求_v1.md)。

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
├── scripts/
│   ├── build-signed-release.sh    # CI 正式签名构建：解码密钥→校验→注入 SIGNING_*→assembleRelease→验签
│   ├── verify_apk_signature.py    # 证明 APK 非 debug key（读 APK Signing Block 证书 DN）
│   └── signing-contract.test.mjs  # 「不同签名」契约守护（node --test，CI 每 PR 跑）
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
        │   ├── data/DeviceIdentity.kt      # UUID + SHA-256 单向指纹（规范 §5.1 契约盐）
        │   ├── data/DeviceAnchor.kt        # 跨卸载锚点（MediaStore/公共 Download，仅 device_id）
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
| R5B | `POST /organizations/switch` | `switchOrganization()` | 切换当前组织（服务端写 current_tenant_id） |
| R6 | `POST /tenant_capabilities` | `setCapabilityEnabled()` | 详情页开通/关闭，乐观更新+失败回滚 |
| R7 | `POST /pay/recharge` | `recharge()` | 充值下单（金额单位：分） |
| R8 | `GET /pay/orders/{order_no}` | `orderStatus()` | 查单轮询 |
| R9 | `POST /crash-reports` | `reportCrash()` | 诊断期堆栈上报（best-effort，不需 token） |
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
./gradlew lintDebug                              # lint（可选）

# 正式签名 release：CI 走 scripts/build-signed-release.sh（从 secrets 注入下面这组变量）；
# 本地手工构建就把 SIGNING_* 指向你的 keystore（缺省时 release 仍是 unsigned）：
#   SIGNING_STORE_FILE=/path/release.p12 SIGNING_STORE_PASSWORD=... \
#   SIGNING_KEY_ALIAS=... SIGNING_KEY_PASSWORD=... ./gradlew assembleRelease
# storeType 按扩展名推断（.p12/.pfx→PKCS12，否则 JKS），可用 SIGNING_STORE_TYPE 覆盖。
```

产物：`app/build/outputs/apk/debug/app-debug.apk`（debug 签名）、
`app/build/outputs/apk/release/app-release.apk`（正式签名，需密钥）、
`app/build/outputs/apk/release/app-release-unsigned.apk`（无密钥时的 release）。

CI 签名 secrets（仓库 Settings，不在仓库里）：
`ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD`。

最近一次验证结果：

| 检查 | 结果 |
|---|---|
| `testDebugUnitTest` | BUILD SUCCESSFUL，21 用例 0 失败（PayloadParser / ApiContract / DeviceIdentity） |
| `assembleDebug` | BUILD SUCCESSFUL，APK ≈ 9.9 MB |
| `assembleRelease`（无密钥） | BUILD SUCCESSFUL（R8，unsigned，≈ 3.2 MB） |
| `build-signed-release.sh`（临时自签证书端到端） | 产出 `app-release.apk`（≈ 3.3 MB），验签脚本确认**非 debug key** |
| `verify_apk_signature.py`（反向用例） | 正确识别 debug 包（CN=Android Debug）与 unsigned 包并返回非零 |

## 6. 当前状态与未决事项

- **未完成真机/模拟器联调**：本机无可用模拟器与真机；生产入口
  `https://ceosaas-admin.pages.dev/mobile/api` 已实测可访问（2027-01-01，与旧入口同源同 payload），
  真机安装与端到端登录/支付仍待做。
- **签名与发布**：release 已接正式签名通路——CI 经 `scripts/build-signed-release.sh`
  注入 `SIGNING_*`（secrets 见 §5）并验签；PR 侧同时产出 debug 包与（有密钥时的）正式包，
  发布流水线（mobile-release.yml）只接受正式签名包，缺密钥即大声失败。本地无密钥时
  release 保持 unsigned，不影响开发。
- **H5 旧版**：`mobile/app`（uni-app）退役路线与已装机 1.3.0 的处置见
  [H5退役与旧版处置.md](H5退役与旧版处置.md)。
- **后端交付**：接口字段级契约见 [`../ceoSaas接口需求_v1.md`](../ceoSaas接口需求_v1.md)。

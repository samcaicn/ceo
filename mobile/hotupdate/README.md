# CEOBuddy Android 统一热更 feed（ceobuddy-android）

v1（原生安卓 `com.ceobuddy.app`，工程在 `mobile/native/android`）与
v2（Flutter `com.aiboss.app`，工程在 `mobile-v2/flutter`）**共用同一套更新源**：
一份 manifest、每个 APK 一个 sha256、整份 manifest 一把 Ed25519 签名。

两端各自实现同一契约（见下），互不依赖对方代码；差异只在平台 API。

## 1. 布局与地址

```
https://ceobuddy-updates.pages.dev/android/
├── manifest.json        # 签名对象：原文字节（不是 canonical JSON，改一个空格即失效）
├── manifest.sig         # Ed25519 签名，base64（无换行），签名对象 = SHA-256(manifest.json 字节)
└── apks/
    ├── ceobuddy-v1-0.1.1-arm64-v8a.apk
    ├── ceobuddy-v2-2.1.0-armeabi-v7a.apk
    └── ...
```

- manifest **按端分条目**（`apps[]`），所以「最新版」对 v1/v2 是各自独立的版本线；
  一条 feed 同时服务两个 App，新增端只需加一个 `id`。
- APK 文件名里带端 id / 版本 / ABI，URL 一律**绝对 https**。
- 现有 `ceobuddy-updates` Pages 项目已经托管 `/ceobuddy`（H5 素材）。
  ⚠️ Pages 部署是**整站替换**：发布本 feed 时，`--out` 目录必须同时包含
  `ceobuddy/**`（H5 素材）与 `android/**`，否则会把 H5 热更源一起抹掉。

## 2. manifest schema

```json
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
      "changelog": "修复…",
      "artifacts": [
        {
          "abi": "arm64-v8a",
          "url": "https://ceobuddy-updates.pages.dev/android/apks/ceobuddy-v1-0.1.1-arm64-v8a.apk",
          "sha256": "<小写 hex 64>",
          "size": 12345678
        }
      ]
    }
  ]
}
```

| 字段 | 含义 |
|---|---|
| `feed` | 必须是 `ceobuddy-android`，不符即拒绝（防喂错源） |
| `version` | 该端要升级到的版本（点分数字串） |
| `minVersion` | 低于它的装机**跳过此包**（`current < minVersion` ⇒ 不提示，与 H5 updater 语义一致） |
| `force` | 预留：强制升级位，当前两端未消费 |
| `abi` | `arm64-v8a` / `armeabi-v7a` / `x86_64` / `universal`；客户端精确匹配优先，`universal` 兜底 |

## 3. 签名方案

与 WeAuto 更新签名同构（用户已确认 ceobuddy 复用 weauto 的更新体系）：

```
digest = SHA-256(manifest.json 原始字节)
sig    = Ed25519_sign(priv, digest)        # 纯 Ed25519，消息就是这 32 字节摘要
manifest.sig = base64(sig)
```

- 私钥：WeAuto 的 `UPDATER_SIGN_KEY`（hex32 种子），备份在
  `backup/signing-material/weauto-updater-keys.json`（工蜂 `backup/signing-material` 分支）。
  发布时通过 `--key-file` / `--key-hex` 传入，**不进仓库**。
- 验签公钥（硬编码进两端，构建期注入亦可）：

  ```
  51a16ab8efa4ca55173e739140150ca7daf70d95f0122e7925a7500ba4163393
  ```

- 校验失败 ⇒ **整份 manifest 作废**，不下载任何 APK（fail-closed）。

## 4. 客户端契约（两端一致）

1. `GET <base>/manifest.json`、`GET <base>/manifest.sig`（无缓存：`cache: no-store` / `Cache-Control`）。
2. 验签（上节）；失败即放弃本次检查，可静默重试。
3. 解析后按自己的 `id` 找条目（v1=`ceobuddy-v1`，v2=`ceobuddy-v2`）；找不到 ⇒ 视为无更新。
4. 版本比较：`entry.version <= current` ⇒ 无更新；`current < entry.minVersion` ⇒ 跳过。
5. 按本机 ABI 选 artifact（精确匹配 → `universal` → 列表首个）。
6. 下载 APK，逐字节算 sha256 与 `artifact.sha256` 比对；不符 ⇒ 删除并放弃。
7. 拉起系统安装器。覆盖安装要求新包与已装包**同签名证书**（两端各自用同一 keystore，见下）。
8. 回写本机「已装版本 / 已装 sha」，下次不再重复提示。

### 各端落点

| | v1 原生 | v2 Flutter |
|---|---|---|
| 代码 | `app/src/main/java/com/ceobuddy/app/update/`（`FeedModels.kt` / `FeedSignature.kt` / `FeedUpdater.kt`） | `lib/android_feed.dart`（`AppUpdater` 的 `feed` 通道） |
| 入口 | 「我的」页「检查更新」按钮 + 启动时 pending 提示 | 设置页「检查更新」（原有 UI 不变） |
| 单测 | `app/src/test/java/com/ceobuddy/app/update/` | `test/android_feed_test.dart` |
| 签名库 | BouncyCastle（`org.bouncycastle:bcprov-jdk18on`） | `cryptography` 包的 `Ed25519()` |
| 安装 | `FileProvider` + `ACTION_VIEW`（`REQUEST_INSTALL_PACKAGES`） | `open_filex`（既有） |

## 5. 发布流程

```bash
# 1) 准备站点目录：H5 素材树 + android 树（Pages 是整站替换，见 §1 警告）
mkdir -p dist/update-site
cp -r dist/update-feed/ceobuddy dist/update-site/     # 既有 H5 素材

# 2) 发布某一端（幂等：同 id 覆盖条目，另一端条目原样保留）
CEOBUDDY_ANDROID_FEED_SIGN_KEY=<hex32> \
bun mobile/hotupdate/publish.mjs \
  --app ceobuddy-v2 --version 2.1.0 \
  --apk arm64-v8a=mobile-v2/flutter/build/app/outputs/flutter-apk/app-arm64-v8a-release.apk \
  --apk armeabi-v7a=mobile-v2/flutter/build/app/outputs/flutter-apk/app-armeabi-v7a-release.apk \
  --min-version 2.0.0 --changelog "门店调度…" \
  --base-url https://ceobuddy-updates.pages.dev/android \
  --out dist/update-site

# 3) 自检（CI 闸门：重算 sha256 + 验签）
bun mobile/hotupdate/publish.mjs --check --out dist/update-site \
  --base-url https://ceobuddy-updates.pages.dev/android

# 4) 部署（必须整站目录）
wrangler pages deploy dist/update-site --project-name ceobuddy-updates --branch main
```

- 私钥只从环境变量 / 本地密钥文件读（`--key-hex` 仅限临时调试，别写进脚本历史）。
- `--check` 用公钥验签，**不需要私钥**，因此可以进 CI 做发布物自证墙。

## 6. 回滚

把旧版本的条目重新发布一次即可（版本号高于当前、`minVersion` 保持不变）。
签名与 sha256 机制保证回滚包同样是可验证的；不要试图「删掉 manifest 里的坏条目」——
那会让所有已装机永久收不到更新。

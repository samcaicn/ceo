# CEOBuddy 移动版（uni-app · Vue3 + TS + Vite）

设计文档：[CEOBuddy移动版_设计文档_v1.md](../CEOBuddy移动版_设计文档_v1.md) ｜ 选型依据：[开源参考项目筛选_v1.md](../开源参考项目筛选_v1.md)

一个**面向用户的瘦客户端**：能力大厅（搜索 + 分类 + 已开通筛选）/ 能力详情（对话式演示 + 结果卡 + 收藏）/ 对话（本地记录）/ 我的（账户概览、绑定、8 位邀请码、我的分享码、收藏与最近使用、指纹、钱包、版本与更新）。所有内容直连 ceoSaas 云端（`/mobile/api/*`），**无需手机号登录**即可只读浏览，绑定是可选增强。

## 运行

```bash
pnpm install
pnpm dev:h5          # 浏览器预览
pnpm dev:mp-weixin   # 微信开发者工具打开 dist/dev/mp-weixin
pnpm dev:app         # 需 HBuilderX（App 真机/打包）
```

## 构建与校验

```bash
pnpm test             # vitest：store/client/pay/markdown/update 逻辑单测（Node 环境，stub uni）
pnpm typecheck       # vue-tsc --noEmit
pnpm build:h5        # → dist/build/h5
pnpm build:mp-weixin # → dist/build/mp-weixin
```

CI（`.github/workflows/mobile-ci.yml`）遵循四条铁律：① 合并只走分支 + PR，main 不直推；② 每个 PR 必须产出可分发的移动端产物——H5、微信小程序包（`ceobuddy-mp-weixin`）、Android APK（CI 默认产出 WebView 套壳包 `ceobuddy-apk`，内置 `native/android/` 的卸载抗丢失设备锚点）；③ `install → test → typecheck → build:h5 → build:mp-weixin` 全绿才算通过；④ 原生基座包（`ceobuddy-apk-native`）依赖 DCloud 离线打包授权与签名密钥（外部输入），默认由仓库变量 `MOBILE_OFFLINE_PACK` 关闭，开启后缺任何前置项都**显式报错**，不静默变绿。

## 线上地址（已上线）

| 用途 | 地址 |
|---|---|
| H5 应用 | https://ceobuddy-mobile.pages.dev/ |
| 热更源 | https://ceobuddy-updates.pages.dev/ceobuddy/<version>/version.json |
| ceoSaas API | https://ceobuddy-mobile.pages.dev/mobile/api（移动端同域 Pages Function → Service Binding，已验证；旧 `/api` 入口暂作过渡别名） |

发布流程：① `pnpm build:h5`（版本号自动写入包名与清单路径；同时生成 `functions/mobile/api/[[path]].js` 统一入口代理、旧入口别名 `functions/api/[[path]].js` 与 `wrangler.toml` 的 `API` Service Binding 声明）；② `pnpm release:materials --dir dist/build/h5 --version <v> --base-url https://ceobuddy-updates.pages.dev/ceobuddy/<v> --out dist/update-feed/ceobuddy/<v> --exclude functions --exclude wrangler.toml`（`--out` 必须以 `ceobuddy/<v>` 结尾：清单里的绝对 URL 要落在镜像树的同一前缀上，否则 `<feed>/<v>/version.json` 会 404；部署文件不进热更负载）；③ 把旧版本清单改指到新载荷（热更按**运行版本**取清单：`<feed>/<currentVersion>/version.json`，见 `src/update/index.ts`；不改的话老装机永远提示「已是最新」）——遍历 `dist/update-feed/ceobuddy/*/version.json`（除本次 `<v>`）写入 `{version:<v>, changelog, assets}`；④ `wrangler pages deploy dist/update-feed --project-name ceobuddy-updates --branch main` 传热更源；⑤ `cd dist/build/h5 && wrangler pages deploy . --project-name ceobuddy-mobile --branch main` 发生产。两个坑：**cwd 必须是 `dist/build/h5`**——wrangler 只从当前工作目录解析 `./functions`，在 `mobile/app` 下执行 `pages deploy dist/build/h5` 会静默丢掉函数（部署成功但线上回退 SPA，且没有任何报错）；**必须 `--branch main`**——Service Binding 只挂在生产环境，预览分支没有 `API`，接口会 1101。发完用 `curl -s https://ceobuddy-mobile.pages.dev/mobile/api/mobile/bootstrap` 复验（应返回 JSON 而非 `<!doctype html>`），并抽查旧版清单 `curl -s https://ceobuddy-updates.pages.dev/ceobuddy/<旧版>/version.json` 的 `version` 是否已指向新载荷。端上默认请求唯一入口 `https://ceobuddy-mobile.pages.dev/mobile/api`，无需额外配置。

## 设备指纹与一机一码（卸载重装口径）

云端已上线 `POST /devices/register`（幂等，按指纹返回同一 `device_id`）。端上在启动时静默注册，之后把 `X-Device-Id` / `X-Device-Token` 成对带在需要设备身份的请求上；绑定/SSO 会把 `device_id` bake 进会话。设备令牌 30 天有效，端上每 7 天续签一次。完整强制规范（隐私红线、摘要版本化、锚点协议、双端测试矩阵）见 [`../设备指纹开发规范_v2.md`](../设备指纹开发规范_v2.md)。

**标识本身不含任何硬件身份**：本地生成随机 v4 UUID，上传的是 `sha256(应用盐 | 平台 | 稳定信号)`；本端不上传 IMEI、IMSI、MAC、ANDROID_ID、序列号、IDFA、IDFV 或生物信息（跨端受限分量口径见规范 §3.2：`mobile-v2` 因第三方 SSO 协议保留最低权重的 SSAID 辅助分量）。Android 可用时优先读取 **OAID**（MSA 匿名标识，用户可在系统设置重置），且只把它的一向哈希发给云；OAID 不可用时回退到本地 UUID。

| 平台 | 卸载重装后是否一致 | 机制 |
|---|---|---|
| Android · CI WebView 套壳包 | ✅ | 本地 UUID 同时镜像到公共 `Download/CEOBuddy/ceobuddy-device.json`（`native/android/DeviceAnchor.java` 经 MediaStore 读写，CI 已装入 APK）；重装后恢复同一 UUID → 同一指纹 → 同一云设备记录（令牌重签）。用户手动删除该文件或换机则视为新设备。 |
| Android · uni-app 原生基座 | ✅（有 OAID 时） | `plus.device.getOAID` 驱动的指纹跨安装稳定；基座不提供 OAID 时需按同一锚点协议接入 MediaStore/UTS 插件，否则回退为普通本地 UUID。 |
| iOS | ⚠️ 未承诺 | 工程内没有 iOS 打包链路，`window.KeychainBridge` 只是预留协议；Apple 不保证 Keychain 条目在删除 App 后仍保留（DTS 281900022），设备一致性靠账号绑定恢复。 |
| H5 / 微信小程序 | 按浏览器/微信存储 | 无“卸载”语义；同一浏览器/storage 不变即一致，清理站点数据或无痕模式会视为新设备。 |

隐私边界：OAID 原文不落盘（读取后立即参与哈希）、不上传；应用盐只是本地常量，用于避免与其它 App 的指纹碰撞，不是保密密钥。锚点文件只含一个 UUID，不含账号、token 或业务数据。

## 开发阶段接口请求采集

开发构建自动记录 App 实际发出的每个接口调用，用于联调与需求核对；生产构建不展示入口、不收集。

- 开启：`pnpm dev:h5` / `pnpm dev:mp-weixin` 等 dev 服务自动开启；也可用 `VITE_REQUEST_LOG=1` 强制开启、`=0` 强制关闭。
- 查看：「我的」→「版本与更新」→「接口请求」（仅 dev 构建显示）。
- 内容：方法、路径、状态码、耗时、错误文案；环形缓冲最多 200 条，支持复制与清空。
- 持续监测：冷启动自动恢复最近 200 条（`ceobuddy.dev.request-log`），重启不丢线索；损坏条目自动过滤。
- 隐私：不记录请求体、Authorization、设备令牌或任何 token。

实现：`src/api/requestLog.ts`（采集/格式化）+ `api/client.ts` 的 `sendOnce` 埋点 + `pages/mine/index.vue` 面板。

## 联调环境（.env）

复制 `.env.example` 为 `.env`（已 git-ignore）后按环境填写：

```bash
cp .env.example .env
```

| 变量 | 作用 | 缺省行为 |
|---|---|---|
| `VITE_API_BASE` | ceoSaas 用户面地址 | 默认 `https://ceobuddy-mobile.pages.dev/mobile/api`（移动端同域入口，已验证可达；`api/client.ts`） |
| `VITE_UPDATE_MANIFEST` | 热更清单 URL 覆盖 | 留空 = 用默认生产热更源（按版本拼接）；设为非空 URL 换到其它源 |

联调 checklist（首次对真实环境）：① 填好 `VITE_API_BASE`；② 浏览器/H5 先验匿名只读 `/mobile/bootstrap`；③ 需要时用测试账号走 bind → 开通能力 → 加入组织（8 位码）→ 充值沙盒；④ 断网验证 mock 兜底与缓存展示；⑤ 按上文发布流程发一版素材，演练检测→下载→校验→回滚全链路（当前生产热更源已上线）。

注：短信 / 手机号绑定入口暂时下线（`phoneBindingEnabled = false`，实现与单测保留），SSO 与游客浏览不受影响；「我的」页其余信息无需登录即可查看。

**工具链（`scripts/`，零依赖 Node 脚本）**

| 命令 | 作用 |
|---|---|
| `pnpm mock:saas [port]` | 起本地伪后端（实现《ceoSaas接口需求_v1》全部 9 个接口，含匿名设备注册），同时接受 `/api/*` 与 `/mobile/api/*`，端上 `VITE_API_BASE=http://127.0.0.1:8787/mobile/api` 即可全流程演示 |
| `pnpm smoke:saas [base]` | 契约冒烟：对 mock 自测或对真环境验收（10 步全绿即联调就绪） |
| `pnpm release:materials --dir <目录> --version <版本> --base-url <URL前缀> [--exclude <前缀>]` | 生成热更清单 `version.json` + 与构建树一致的负载（含 sha256）；`--exclude` 把 Pages Function / `wrangler.toml` 等部署文件排除在热更资产之外；托管到默认热更源对应路径即生效（无需配 env） |

## 拿到 APK

现状：CI 每个 PR **默认**产出 WebView 套壳 APK（artifact `ceobuddy-apk`，零配置）；原生基座包（`ceobuddy-apk-native`）需仓库变量 `MOBILE_OFFLINE_PACK=true`，未开启时该 job 显示 **skipped**（显式跳过，不是失败；铁律见上）。

**C. CI 默认产物（推荐，零配置）**：打开最新 PR 的 Actions run → 页面底部 Artifacts → 下载 `ceobuddy-apk`（包名 `com.ceobuddy`，内置该次 H5 构建，debug 签名，可直接安装）。命令行等价：`gh run download <run-id> -n ceobuddy-apk`。

**A. 本机云打包，立等可取（约 3–5 分钟）**：HBuilderX 打开 `mobile/app` → 登录 DCloud → 「发行 → 原生 App-云打包」→ Android → 证书先用公共 / 测试证书 → 直接下载 apk（`manifest.json` 的 `appid` 为空时按引导创建应用获得 appkey）。

**B. CI 自动出原生基座包（配一次，之后每个 PR 都有产物）**：

1. dev.dcloud.net.cn 下载离线打包 SDK 与模板工程，把 gradle 工程目录（含 dcloud SDK）打成 zip，传到 CI 可匿名下载的内部地址；
2. 仓库 Settings → Secrets and variables → Actions → Secrets 添加：`MOBILE_OFFLINE_PROJECT_URL`、`DCLOUD_APPKEY`、`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`；
3. 同页 Variables 添加 `MOBILE_OFFLINE_PACK = true`；
4. 重跑 workflow（`workflow_dispatch` 或新 push）：run 底部出现 `ceobuddy-apk-native` artifact，直接下载。缺任何一项都会 `::error::` 显式失败，不会静默变绿。

## 目录

```
src/
  api/client.ts    云端契约（bootstrap/绑定/入会/开通/支付），token 本地存储
  api/platform.ts  运行时平台判断（App / H5 / 小程序），供支付分支与测试替换
  api/pay.ts       native 支付（code_url → 微信/支付宝收银台，服务端回调为准）
  api/mock.ts      公开只读兜底数据（离线/未连通时游客仍可逛）
  api/requestLog.ts 开发阶段接口请求采集（dev 自动开启；不含 body/token）
  device/           identity.ts（本地 UUID/OAID/指纹/锚点协议）+ sha256.ts + 单测
  store/session.ts 唯一前端状态；游客会话可读，动作需 token
  components/      CapabilityCard / TabBar / MarkdownText + markdown.ts（行内解析纯函数）
  pages/           index(大厅) detail(详情+演示) chat(对话) mine(我的)
  test/            setup.ts（内存版 uni stub）+ helpers.ts
  types/           与后端字段一一对应的类型（media_json、demoScript…）
  update/          §5.4 热更（抄 weauto/updater.py）：清单 → 流式下载(进度) → sha256 →
                   先备份旧包 → 应用 → 失败/篡改自动回滚；用户数据键不入状态，回滚零损伤
native/android/    CI WebView 套壳原生源码：MainActivity + DeviceAnchor（MediaStore 抗卸载锚点）
```

## 测试

```bash
pnpm test   # vitest run：src/**/*.spec.ts，Node 环境 + 内存 uni stub
```

逻辑层单测共 112 例，覆盖十二处易错点：`parseInlineMarkdown`（气泡粗体/代码切分）、`api/client`（地址拼接、401 清 token、错误归一化、并发相同 GET 合并为一次、POST 不合并、设备注册幂等/409 重签、X-Device-* 成对下发、分享码铸取/兑换）、`device/identity`（本地 UUID 生成与持久化、平台识别、OAID 归一、指纹派生、原生桥自动探测/写回/晚注入、畸形锚点降级、重置）、`api/pay`（H5 只建订单返回未支付、可复制支付链接 vs App `requestPayment(orderInfo/tradeNO)`、轮询超时）、`store/session`（并发 bootstrap 共享同一请求、断网时优先上次真实数据而非演示目录、组织切换、开通失败回滚、指纹失败不谎报成功）、`store/library`（收藏去重/新增置前、最近使用提到最前并挤掉队尾、损坏存储降级为空）、`store/threads`（对话按能力隔离、坏条目与重复 id 过滤、只留最近 100 条）、`api/requestLog`（开始/结束回填、401/网络失败文案、未启用不落记录、200 条环形缓冲与订阅、冷启动持久化恢复与损坏过滤）、`update/updater`（版本比较、sha256 校验、先备份后应用、restoreUpdate 回滚、篡改拒绝、force 重试、下载进度、坏清单/坏资源/离线容忍、非 HTTPS 地址拒收、单资源/总量上限——跑在真实本地 HTTP 服务上，属端到端演练）。UI 组件与页面仍为人工验证（未引入 `@vue/test-utils` / 端到端）。

## 与设计文档的对应

| 设计点 | 实现 |
|---|---|
| §3.2 卡片字段 | `CapabilityCard` + `media_json`（cover/highlights/boundary/角标） |
| §3.2 对话式演示 | `detail` 页渲染 `demoScript`（问/答/结果卡），无素材不放对应位置 |
| §3.3 开通/关闭 | `session.toggleCapability` 乐观更新 + 回滚，写 `tenant_capabilities` |
| §4.1 直连 | `api/client` 只调 `/mobile/api/*`；未登录 401 → 引导「我的」 |
| §5.1 指纹 | 本地门禁（SoterAuthentication），只解锁本地 token |
| §5.2 邀请码 | 复用云端 8 位码链路，UI 在「我的」 |
| §5.3 支付 | `rechargeAndPay`：`/pay/recharge` → `code_url` → native SDK；轮询兜底 |
| §5.4 热更 | `update/`：按 `weauto/updater.py` 机制实现——版本清单 → 下载（带进度）→ sha256 校验 → **先备份当前 payload 再应用** → 失败 / 篡改自动回滚，`restoreUpdate()` 一键恢复；用户数据键不入状态（SKIP_FILES 契约，回滚零损伤）。清单地址默认指向生产热更源（`src/update/feed.ts`），启动静默检查；`VITE_UPDATE_MANIFEST` 仅用于换源 / 显式禁用；`cachedAsset()` 供素材命中本地缓存 |

## 已知限制

- **UnoCSS 未接线**：`unocss/vite` 的配置加载器在 Windows 下会把裸 `C:\...` 路径交给 Node ESM loader，构建以 `ERR_UNSUPPORTED_ESM_URL_SCHEME` 中止。POSIX 环境下恢复只需一步：装回 `unocss`，在 `vite.config.ts` 的 plugins 里加 `(await import('unocss/vite')).default()`。当前样式全部为 SCSS（含 scoped），不依赖原子类。
- **sass 固定 1.x**：Vite 5 走 sass 的 legacy JS API（`sass.render`），sass 2.x 已移除该 API；升级 Vite 时需一并评估。
- **云端接口前缀已定稿**：对外统一走 `https://ceobuddy-mobile.pages.dev/mobile/api`（Pages Function 同域转发并重写为后端 `/api`，不直连 `ceosaas-mobile-api.pages.dev`）；旧 `/api` 入口保留为过渡别名，供已装机的旧负载轮询更新使用，新接入方一律用 `/mobile/api`；本地可用 `VITE_API_BASE` 覆盖，mock 兜底数据只服务于无网/未连通时的浏览演示。
- **设备锚点尚未真机验证**：Android MediaStore 锚点的读写逻辑按 Android 10+ scoped storage / 旧版公共目录两条分支实现，但 CI 只证明 Java 能编译打包，未做「安装→写锚点→卸载→重装→读回同一 UUID」的真机回归；OEM 对 MediaStore 查询的限制也可能让个别机型回退为新设备。
- **OAID 依赖基座能力**：CI 套壳包是纯 WebView，没有 `plus.device.getOAID`，其一致性完全依靠上面的 MediaStore 锚点；HBuilderX 标准基座若未启用 MSA/OAID，同样走本地 UUID + 需要接入的锚点适配。
- **APK 的 CI 前置项**：默认产出的 `ceobuddy-apk` 为 WebView 套壳包（内置 H5 构建、debug 签名，零配置）；原生基座包（`ceobuddy-apk-native`）另需内部维护的离线打包工程（含 dcloud SDK 的 gradlew 工程压缩包）、授权的 `DCLOUD_APPKEY` 与签名证书四件套，以 GitHub Secrets + 仓库变量 `MOBILE_OFFLINE_PACK=true` 注入（workflow 头部有完整清单与报错行为）；套壳包结构与签名完整但未在真机验证，本机手工出原生包仍走 HBuilderX「发行 → 原生 App-云打包」。

## 说明

- 演示数据（mock）只用于无网环境浏览，不代表任何线上承诺。
- 启动读取：首次成功后缓存最近一次云端数据（`ceobuddy.bootstrap.cache`），弱网 / 断网时优先展示用户上次真实数据，无缓存才回落演示目录。
- 界面截图：`mobile/screenshots/{hall,detail,chat,mine}.png`（390×844，H5 构建产物的离线演示态）。
- 视觉：深色沉浸式（大厅全宽大图 feed / 详情大图头图）。云端未提供封面时用 `components/coverTheme.ts` 的渐变 + 字形兜底；存在 `media_json.cover` / `demoGif` / `demoVideo` 时优先真实素材。

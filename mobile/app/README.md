# CEOBuddy 移动版（uni-app · Vue3 + TS + Vite）

设计文档：[CEOBuddy移动版_设计文档_v1.md](../CEOBuddy移动版_设计文档_v1.md) ｜ 选型依据：[开源参考项目筛选_v1.md](../开源参考项目筛选_v1.md)

一个**面向用户的瘦客户端**：能力大厅（搜索 + 分类 + 已开通筛选）/ 能力详情（对话式演示 + 结果卡 + 收藏）/ 对话（本地记录）/ 我的（账户概览、绑定、8 位邀请码、我的分享码、收藏与最近使用、指纹、钱包、版本与更新）。所有内容直连 ceoSaas 云端（`/app/v1/*`），**无需手机号登录**即可只读浏览，绑定是可选增强。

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

CI（`.github/workflows/mobile-ci.yml`）遵循四条铁律：① 合并只走分支 + PR，main 不直推；② 每个 PR 必须产出可分发的移动端产物——H5、微信小程序包（`ceobuddy-mp-weixin`）、Android APK（CI 默认产出 WebView 套壳包 `ceobuddy-apk`）；③ `install → test → typecheck → build:h5 → build:mp-weixin` 全绿才算通过；④ 原生基座包（`ceobuddy-apk-native`）依赖 DCloud 离线打包授权与签名密钥（外部输入），默认由仓库变量 `MOBILE_OFFLINE_PACK` 关闭，开启后缺任何前置项都**显式报错**，不静默变绿。

## 联调环境（.env）

复制 `.env.example` 为 `.env`（已 git-ignore）后按环境填写：

```bash
cp .env.example .env
```

| 变量 | 作用 | 缺省行为 |
|---|---|---|
| `VITE_API_BASE` | ceoSaas 用户面地址 | 默认 `https://ceosaas-mobile-api.pages.dev/app/v1`（生产 Cloudflare Pages 部署，已验证可达；`api/client.ts`） |
| `VITE_UPDATE_MANIFEST` | 热更清单 URL | 空 = 启动时零请求（不检查更新） |

联调 checklist（首次对真实环境）：① 填好 `VITE_API_BASE`；② 浏览器/H5 先验匿名只读 `/mobile/bootstrap`；③ 用测试账号走 bind → 开通能力 → 加入组织（8 位码）→ 充值沙盒；④ 断网验证 mock 兜底与缓存展示；⑤ 配 `VITE_UPDATE_MANIFEST` 后发一版新素材演练热更全链路（含回滚）。

**工具链（`scripts/`，零依赖 Node 脚本）**

| 命令 | 作用 |
|---|---|
| `pnpm mock:saas [port]` | 起本地伪后端（实现《ceoSaas接口需求_v1》全部 8 个接口），端上 `VITE_API_BASE=http://127.0.0.1:8787/app/v1` 即可全流程演示 |
| `pnpm smoke:saas [base]` | 契约冒烟：对 mock 自测或对真环境验收（9 步全绿即联调就绪） |
| `pnpm release:materials --dir <目录> --version <版本> --base-url <URL前缀>` | 生成热更清单 `version.json` + `assets/**`（含 sha256）；托管后配 `VITE_UPDATE_MANIFEST` 即生效 |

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
  store/session.ts 唯一前端状态；游客会话可读，动作需 token
  components/      CapabilityCard / TabBar / MarkdownText + markdown.ts（行内解析纯函数）
  pages/           index(大厅) detail(详情+演示) chat(对话) mine(我的)
  test/            setup.ts（内存版 uni stub）+ helpers.ts
  types/           与后端字段一一对应的类型（media_json、demoScript…）
  update/          §5.4 热更（抄 weauto/updater.py）：清单 → 流式下载(进度) → sha256 →
                   先备份旧包 → 应用 → 失败/篡改自动回滚；用户数据键不入状态，回滚零损伤
```

## 测试

```bash
pnpm test   # vitest run：src/**/*.spec.ts，Node 环境 + 内存 uni stub
```

逻辑层单测共 81 例，覆盖八处易错点：`parseInlineMarkdown`（气泡粗体/代码切分）、`api/client`（地址拼接、401 清 token、错误归一化、并发相同 GET 合并为一次、POST 不合并、分享码铸取/兑换）、`api/pay`（H5 只建订单返回未支付、可复制支付链接 vs App `requestPayment(orderInfo/tradeNO)`、轮询超时）、`store/session`（并发 bootstrap 共享同一请求、断网时优先上次真实数据而非演示目录、组织切换、开通失败回滚、指纹失败不谎报成功）、`store/library`（收藏去重/新增置前、最近使用提到最前并挤掉队尾、损坏存储降级为空）、`store/threads`（对话按能力隔离、坏条目与重复 id 过滤、只留最近 100 条）、`update/updater`（版本比较、sha256 校验、先备份后应用、restoreUpdate 回滚、篡改拒绝、force 重试、下载进度、坏清单/坏资源/离线容忍——跑在真实本地 HTTP 服务上，属端到端演练）。UI 组件与页面仍为人工验证（未引入 `@vue/test-utils` / 端到端）。

## 与设计文档的对应

| 设计点 | 实现 |
|---|---|
| §3.2 卡片字段 | `CapabilityCard` + `media_json`（cover/highlights/boundary/角标） |
| §3.2 对话式演示 | `detail` 页渲染 `demoScript`（问/答/结果卡），无素材不放对应位置 |
| §3.3 开通/关闭 | `session.toggleCapability` 乐观更新 + 回滚，写 `tenant_capabilities` |
| §4.1 直连 | `api/client` 只调 `/app/v1/*`；未登录 401 → 引导「我的」 |
| §5.1 指纹 | 本地门禁（SoterAuthentication），只解锁本地 token |
| §5.2 邀请码 | 复用云端 8 位码链路，UI 在「我的」 |
| §5.3 支付 | `rechargeAndPay`：`/pay/recharge` → `code_url` → native SDK；轮询兜底 |
| §5.4 热更 | `update/`：按 `weauto/updater.py` 机制实现——版本清单 → 下载（带进度）→ sha256 校验 → **先备份当前 payload 再应用** → 失败 / 篡改自动回滚，`restoreUpdate()` 一键恢复；用户数据键不入状态（SKIP_FILES 契约，回滚零损伤）。清单地址由 `VITE_UPDATE_MANIFEST` 注入，启动静默检查（未配置零请求），`cachedAsset()` 供素材命中本地缓存 |

## 已知限制

- **UnoCSS 未接线**：`unocss/vite` 的配置加载器在 Windows 下会把裸 `C:\...` 路径交给 Node ESM loader，构建以 `ERR_UNSUPPORTED_ESM_URL_SCHEME` 中止。POSIX 环境下恢复只需一步：装回 `unocss`，在 `vite.config.ts` 的 plugins 里加 `(await import('unocss/vite')).default()`。当前样式全部为 SCSS（含 scoped），不依赖原子类。
- **sass 固定 1.x**：Vite 5 走 sass 的 legacy JS API（`sass.render`），sass 2.x 已移除该 API；升级 Vite 时需一并评估。
- **云端接口为占位契约**：`/app/v1/*` 路径按设计文档 §4 约定命名，联调时以后端实际路径为准（`VITE_API_BASE` 可整体替换）；mock 兜底数据只服务于无网/未连通时的浏览演示。
- **APK 的 CI 前置项**：默认产出的 `ceobuddy-apk` 为 WebView 套壳包（内置 H5 构建、debug 签名，零配置）；原生基座包（`ceobuddy-apk-native`）另需内部维护的离线打包工程（含 dcloud SDK 的 gradlew 工程压缩包）、授权的 `DCLOUD_APPKEY` 与签名证书四件套，以 GitHub Secrets + 仓库变量 `MOBILE_OFFLINE_PACK=true` 注入（workflow 头部有完整清单与报错行为）；套壳包结构与签名完整但未在真机验证，本机手工出原生包仍走 HBuilderX「发行 → 原生 App-云打包」。

## 说明

- 演示数据（mock）只用于无网环境浏览，不代表任何线上承诺。
- 启动读取：首次成功后缓存最近一次云端数据（`ceobuddy.bootstrap.cache`），弱网 / 断网时优先展示用户上次真实数据，无缓存才回落演示目录。
- 界面截图：`mobile/screenshots/{hall,detail,chat,mine}.png`（390×844，H5 构建产物的离线演示态）。
- 视觉：深色沉浸式（大厅全宽大图 feed / 详情大图头图）。云端未提供封面时用 `components/coverTheme.ts` 的渐变 + 字形兜底；存在 `media_json.cover` / `demoGif` / `demoVideo` 时优先真实素材。

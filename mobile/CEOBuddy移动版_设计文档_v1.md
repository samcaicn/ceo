# CEOBuddy 移动版 · 设计文档 v1.3

> 日期：2026-12-30 ｜ 状态：修订稿 v1.3（非强登录：先进入后用，绑定收口到「我的」），待拍板
> **范围声明**：只做一个**面向用户的 App**。能力只有两个来源——① **能力**（ceoSaas 云端已有的各类能力：可见、可开通、可演示、可在对话中直接用）；② **直连 SaaS 云端**（账号、组织、会话、能力、额度、支付全部来自 ceoSaas 云服务，App 是瘦客户端）。
> **不做技术枯燥功能**：没有治理后台、没有审批流界面、没有成本/运维监控、没有开发者选项、没有技术噱头（热更新等只作为支撑手段，不作为卖点展示）。
> **术语**：产品命名与界面文案统一使用「能力」；开通动作用「开通 / 关闭」。

---

## 1. 一页纸

| 问题 | 结论 |
|---|---|
| 这是个什么东西？ | 一个**能力化的公司 AI 助手 App**：打开就看到「能力」大厅（一张张带图/动图/视频的能力卡片），一键开通，然后在对话里直接用；所有内容直连 ceoSaas 云端。 |
| 用户是谁？ | 老板/高管/小微企业主——一人可能名下多家公司（多组织切换），要的是「看得见、开得了、用得上」，不是技术。 |
| 和大厂的区别？ | 大厂 AI App 是「单账号 + 黑盒能力」；我们是**能力看得见（可视化）+ 一个 App 管多个公司 + 直连云端免部署**（详见 §7）。 |
| 能力从哪来？ | ceoSaas `capabilities` 目录（已有：营销/客服/策划/监测/搜索/外卖/机票/短视频…），App 只呈现与开关，**不造第二套能力源**。 |
| 和 IM 的关系？ | 同一个云端内核：App 里聊的，和在 ilink/飞书里聊的是同一个 agent；IM 里能做的事不受影响（App 不重复造治理/审批）。 |
| 一定要先登录吗？ | **不用**。先进入就能逛能力大厅、看演示（游客只读）；绑定手机号/SSO、加入组织、开通与充值都在「我的」里完成（§5.1 / §5.2）。 |

---

## 2. 功能范围：做什么 / 不做什么

### 做（用户可感知）

1. **能力大厅**：分类浏览、能力卡片（封面/演示动图/视频）、详情、开通/关闭、示例一句话试用。
2. **对话**：与已开通能力对应的 AI 对话（消息即主页）；支持图片/文字/语音输入。未登录只能看演示，真正开聊需在「我的」完成绑定。
3. **组织与身份**：名下多个组织一键切换；加入组织（8 位分享码/组织名）；查看本人在各组织的角色。
4. **账号（非强登录）**：进入即用；在「我的」绑定手机号 + 验证码（或 SSO 一键登录）、绑定组织（8 位码），可开启指纹解锁；支持退出与换绑。
5. **钱包**：查看额度/费用，native 支付充值（微信/支付宝），支付结果与权益到账。
6. **支撑（不可见但必须有）**：热更新（新能力与素材随时上架）、推送通知。

### 不做（技术枯燥/超出范围）

- ❌ 治理后台类：审批中心、任命/踢人、留校查看、开通通道配置；
- ❌ 运营/运维类：成本监测、用量报表、日志调试、灰度控制；
- ❌ 开发者选项、API 调试、版本/changelog 展示页面；
- ❌ 本地 Agent / 离线模式 / 桌面同步（那是 penguin-harness 本地版的事）；
- ❌ 把热更新、设备指纹、加密机制等作为功能或宣传点；
- ❌ 内部技术名词（运行时、端口、源码仓库等）出现在用户界面与文案中。

> 判据：**一个普通老板会不会用**。会用 → 做；只有技术人员会用 → 不做。

---

## 3. 核心功能一：能力（能力大厅）

### 3.1 自动获取

- App 启动即拉取当前用户名下组织的**已上架能力**（`capabilities` + `tenant_capabilities`），一次启动聚合请求返回：组织列表、每组织已开通能力、能力摘要。
- 未登录也能逛「全部能力」（公开只读）；登录后看到「我的组织已开通/未开通」状态。

### 3.2 呈现（图 / 文 / 视频，直观吸引用户）

每个能力一张卡，字段全部来自后端：

| 元素 | 来源 | 说明 |
|---|---|---|
| 封面图 | `media_json.cover` | 卡片主视觉 |
| 演示动图 | `media_json.demoGif` | 列表滚动时静音自动播放（懒加载，省流模式关闭） |
| 演示视频 | `media_json.demoVideo` | 详情页顶部播放 |
| 名称 / 一句话 | `name` / `description` | 如「营销能力：选题→提纲→初稿→校验→发布→复盘」 |
| 要点 chips | `media_json.highlights` | ≤4 条 |
| 边界说明 | `media_json.boundary`（摘 skill_md） | 「投放预算须走审批」等——诚实标注 |
| 状态角标 | `tenant_capabilities.enabled` | 已开通 / 未开通 |

- **详情页**：视频头图 → 要点 → 能做什么 → 暂不支持什么 → 「开通」按钮 → 开通后直接跳对话并带上示例提示词。
- **对话式演示**（重点，参考 tuptup.top 见 §6）：详情页中部放一段「模拟对话」——访客/用户一句真实问题，AI 能力给出回答，并**产出一张结果卡**（如「✓ 已生成：活动策划案 v1 · 含预算与排期」）。比静态截图直观，让用户三秒看懂能力价值。演示剧本与结果卡样式均由后端字段下发（`media_json.demoScript`），App 只渲染。
- **反黑盒铁律**：没有媒体就不摆播放器，没有演示就不放视频位；**禁止出现后端不存在的效果承诺**（与内核能力边界条款同源）。

### 3.3 开通与关闭

- 「开通」= 写 `tenant_capabilities`（启用）；「关闭」= 停用（保留配置，可再开）。
- 需要组织权限的能力（如对外发布、交易类）在开通时提示所需角色，由云端校验，App 只展示结果。

### 3.4 使用（对话中调用）

- 能力开通后，对话页顶部出现「能力胶囊」（如 [营销] [机票]），点选即带着该能力语境开聊；能力识别/路由由云端内核负责，App 不做关键词逻辑。
- 对话结果里的结构化动作（如下单、付款码）渲染成卡片，可一键继续（如「去支付」）。

### 3.5 演示素材生产（内容侧，非 App 功能）

- 后台上传封面/视频 → CDN/OSS；`demoGif` 建议由后台工具从录屏自动生成；`demoScript` 由运营按模板填写（后期流水线，P3）。

---

## 4. 核心功能二：直连 SaaS 云端

### 4.1 连接与鉴权

```
CEOBuddy App ──HTTPS──▶ ceoSaas 云端 API（同域 `/mobile/api/*`，用户面；代理重写为后端 `/api/*`）
                          ├─ 身份/组织/能力/会话/额度/支付   ← 全部云端
                          └─ 内网面（/rpc、/admin、机器接口）← App 永不触碰
```

- App **直连** ceoSaas 的公网用户接口（同一套 SaaS 服务，不署本地、不搞中间层）；
- 鉴权：未登录 = 公开只读（能力目录与演示素材，`capabilities`/`tenant_capabilities` 公开视图）；在「我的」完成绑定后签发会话 token（access 短效 + refresh 长效，服务端可吊销）；指纹只做本地门禁（§5.1）；
- 云端负责全部业务逻辑与数据；App 只做渲染、交互与本地缓存（缓存可被服务端状态覆盖）。

### 4.2 为什么强调「直连」

- 用户零部署：不用买服务器、不用装环境、不用学配置；换手机登录即恢复；
- 能力更新实时：云端能力上架/下架，App 下次启动即同步；
- 与既有铁律一致：App 属**用户面**；机器/RPC/管理面仍只走 Service Binding（内网），公网 404——这条不变。

### 4.3 组织与身份

- 顶部组织切换器：名下所有组织（含申请中的状态）；切换即换语境、能力、额度；
- 与 OPC/董事会制、`memberships`/`current_tenant_id` 口径完全一致，App 不新增身份模型。

---

## 5. 支撑功能（不打扰用户，但必须有）

### 5.1 指纹解锁（绑定收口在「我的」）

- **不强登录**：安装后直接进入——能力大厅、能力详情、对话式演示都能以游客身份浏览；只有「开通能力 / 加入组织 / 充值 / 查额度」才要求身份；
- **绑定入口统一在「我的」**：手机号 + 短信验证码，或 SSO 一键登录 → 云端发 token → 存入 Keychain/Keystore；
- 绑定后可开启「指纹解锁」：系统生物识别（Face ID/Touch ID/屏下指纹）通过即解锁本地 token，静默续期；
- **定位**：指纹只是本地门锁，服务端只认 token；换设备/退出走完整登录；生物信息不出设备；
- 连续失败或设备 biometric 变更 → 回落密码/验证码复核；隐私政策明示用途。

### 5.2 8 位分享码绑定组织

- 完全复用 ceoSaas 现行链路：`generateBindingCode(8)` 纯数字码、`binding_codes`（TTL 10 分钟）、`complete.ts`（`candidateOrgs` → `completeJoin`）、`join_requests` 台账；
- App 内：「输入邀请码」大键盘页 → 匹配到组织卡片 → 申请加入（先自动加入、后审批）→ 「我的」里看状态；
- 分享动作只含**数字码**（系统分享面板），不带任何链接（消息零 URL 铁律同样约束 App 文案）；
- 未登录也可先浏览；绑定身份与加入组织的动作统一收口到「我的」（与 §5.1 同一入口）。
- 与 IM 内入会体验完全同源，App 不发明新语义。

### 5.3 native 支付

- 复用 SSO 收款：`SsoPayClient → POST /pay/recharge {amount_fen, channel}` → `code_url`；查单 `/pay/orders/{order_no}`；回调 `sso-pay-notify` 不动；
- App 拿到 `code_url` 后调**微信/支付宝 native SDK** 起原生收银台（`channel=wxpay|alipay`），支付结果以**服务端回调**为准（轮询兜底）；
- 页面只展示：档位/金额/赠送额度、支付方式、成功动效、失败归因；欠费场景沿用现有 `recharge-flow` 状态机（与 IM 行为一致）。

### 5.4 热更新（让用户无感地用到新能力/新素材）

- 抄 `weauto/updater.py` 的机制：版本清单（version/url/sha256/force/changelog）→ 下载进度 → sha256 校验 → 替换 → 备份回滚 → 跳过用户数据 → 失败自动回滚；
- 用途收窄为：**能力详情素材、卡片封面、文案、活动配置**随云端上架即时更新（wgt 资源包 + 清单 JSON）；
- iOS 只热更静态资源/配置（遵守 App Store 3.3.2），逻辑变更走审核；安卓不限；
- 对用户来说就是「今天上架的能力，明天打开就有」，无任何技术感知。

---

## 6. 呈现参考：tuptup.top（ChatBuddy「7×24 AI 分身代聊」）

> 来源：`https://tuptup.top`（SPA 正文提取，2026-12-30）+ 同源落地页样式（face.tuptup.top `landing.css` 变量体系）。以下元素直接映射到能力展示。

### 6.1 首屏结构（可照搬的叙事顺序）

1. **一句大标题 + 一句副标**：标题给结论（例："7×24 AI 分身代聊"），副标讲人话场景（例："大家都忙，让懂我们彼此的 AI 先聊聊意向"）。→ 我们的对应：大标题"你公司的 AI 能力，随手即用"，副标"看见每个能力怎么干活，开通就能聊"。
2. **右侧一张"活的"演示板**：不是截图，是一段正在进行的模拟对话（访客问 → AI 答 → **产出结果卡**）。→ 对应 §3.2 对话式演示 + 结果卡。
3. **一条数字信任带（stat-strip）**：如「7×24 在线 / 已服务 N 家 / 平均响应 N 秒」。→ 对应"能力大厅"顶部：已开通能力数、今日剩余额度、组织数。
4. **极简单 CTA**：一个输入框 + 一个按钮（"30 秒开通"）。→ 我们不把首页做成登录墙：先逛后绑定，登录/绑定入口收在「我的」（手机号 + 验证码，或 8 位码一键加入组织）。

### 6.2 演示对话的表现手法（重点借鉴）

- **双人交替气泡**：左侧访客（灰）、右侧 AI（品牌色），头像用 emoji/图形标识（🍶 醇香酒业）——成本低、信息密度高；
- **状态角标**：AI 卡头部「● 在线」、能力标签行（"白酒 · 酒类代理 · 代理政策·起订量·区域保护"）——让"这是什么能力"不言自明；
- **过程透明标签**：如「🌐 已自动翻译：访客用英文，你后台看到中文」——把能力的隐藏价值显性化；
- **结果卡**："✓ 已捕获线索：微信 138xxxx · 城市 成都 · 意向：区域代理"——**能力的成果外显为一张可炫耀的卡片**（移动端的"成果卡"可直接分享）。

### 6.3 视觉 token（同源 landing.css，可复用）

| 项 | 值 | 移动端用法 |
|---|---|---|
| 主色 | `#2f6bff`（深 #1d4ed8） | 主按钮、选中态、AI 气泡 |
| 辅助色 | cyan `#22c7e8` / green `#10b981` | 在线点、成功态 |
| 深底 | `#0a1329`～`#101f47` 渐变 + 径向光晕 | 首页顶部 Hero 区/能力详情头图底色 |
| 圆角 | 卡片 16px / 按钮 10px | 全局 |
| 质感 | 玻璃拟态（半透明白 + backdrop-blur）+ 柔和投影 | 能力卡、结果卡、底部操作条 |
| 微动效 | 按钮 hover 上浮 2px、滚动显现（3s 兜底防空白）、脉冲绿点 | 同上（移动端改为按压回弹 + 滚动渐入） |

---

## 7. 差异化（用户视角，一句话讲清）

| 大厂 AI App | CEOBuddy 移动版 |
|---|---|
| 黑盒：它有什么本事，你猜 | **能力看得见**：每个能力一张卡 + 对话式演示，开通即用 |
| 一个账号一个聊天框 | **一个 App 管你名下所有公司**，组织一键切换 |
| 要部署/要配置/要学 | **直连云端**，登录即用，能力随时上新 |
| 什么都敢承诺 | **诚实边界**：没接入的能力明说「暂不支持」并给替代路径 |
| 不注册不能用 | **先逛后绑定**：进来就能看能力演示，要用再在「我的」绑定 |

传播语：**「不是又一个聊天框，而是你名下公司的能力商店 + 随身助理。」**

---

## 8. 底座选型（GitHub 调研，2026-12-30 核验）

| 仓库 | Star | License | 技术栈 | 最近更新 | 定位 |
|---|---|---|---|---|---|
| [codercup/unibest](https://github.com/codercup/unibest) | 2.9k | MIT | uni-app+Vue3+TS+Vite+UnoCSS | 2026-03 | **主选底座** |
| [dcloudio/uni-app](https://github.com/dcloudio/uni-app) | 41.7k | Apache-2.0 | Vue/JS 官方框架 | 2026-12 | 框架本体（wgt 热更原生） |
| [obytes/react-native-template-obytes](https://github.com/obytes/react-native-template-obytes) | 4.4k | MIT | Expo+TS+Tailwind | 2026-12 | 备选底座（动效上限高） |
| [Aashu-Dubey/React-Native-UI-Templates](https://github.com/Aashu-Dubey/React-Native-UI-Templates) | 1.5k | MIT | RN+TS | 2025-04 | 交互素材库 |
| [Expensify/App](https://github.com/Expensify/App) | 5.2k | MIT | RN+TS | 2026-12 | 架构参考（过大，不直接二开） |
| [iampawan/FlutterExampleApps](https://github.com/iampawan/FlutterExampleApps) | 21.5k | **无 license** | Flutter/Dart | 2024-08 | 仅灵感，**不得复制代码** |

**主选 uni-app（unibest）**：热更/支付/指纹/上架/国内生态最顺，且与 weauto 热更机制同构；**备选 RN（obytes）**：长期动效上限更高；**不推荐 Flutter**（无授权参考 + Dart 栈割裂）。

> **落地进展（2026-12-30）**：已按主选栈在 `mobile/app` 建工程（uni-app Vue3 + TS + Vite；`@dcloudio/*` 全量对齐同一 build `3.0.0-4070620250821001`，vite 5.2.8 / vue-tsc 3.4）：能力大厅（卡片流 + stat-strip + 组织切换）、能力详情（对话式演示 + 结果卡 + 开通）、对话页、我的（绑定 / 8 位码 / 指纹 / 钱包）四页可运行；`vue-tsc` typecheck 与 H5、微信小程序双端构建本机通过；GitHub Actions `Mobile CI`（install → test → typecheck → build:h5 → build:mp-weixin + 产物上传）已配置并已在 GitHub 实际跑通（PR #1，Mobile CI 全绿），并把 APK 纳入交付契约（workflow 内置离线打包 job，由仓库变量 `MOBILE_OFFLINE_PACK` + secrets 驱动，前置项缺失即显式报错）。vitest 逻辑单测 61 例（行内 Markdown 解析、请求错误归一化 / 401 清 token / 并发请求合并、支付 H5/App 双路径与轮询超时、bootstrap 并发去重 / 断网优先上次真实数据 / 开通失败回滚 / 指纹失败不谎报成功、热更备份-回滚-进度演练）；体验侧完成**深色沉浸式视觉改版**：大厅改为全宽大图卡竖向 feed（封面即卡片，标题压在图上渐变蒙层，下滑露出下一张），详情页改为大图头图 + 浮层标题 + 深色玻璃内容卡，对话页含能力语境胶囊与「试试这样问」建议，四页与吸底 TabBar 统一深色；同时保留首屏骨架屏、分类空态与离线示例提示。390×844 界面截图见 `mobile/screenshots/`。**热更（§5.4）按 `weauto/updater.py` 机制落地**：版本清单 → 流式下载（带进度）→ sha256 校验 → **先备份当前 payload 再应用** → 校验失败 / 篡改即拒绝并保留旧态（`rejected` 锁定）→ `restoreUpdate()` 一键回滚；用户数据键位于更新状态之外，对应 weauto 恢复时的 SKIP_FILES 契约，回滚零损伤。链路用例跑在真实本地 HTTP 服务上（H5 走 Web Crypto；小程序端 digest 与 wgt 原生资源包机制仍待接入）。细节见 `mobile/app/README.md`，竞品调研 / 差异化 / 升级路线见 `mobile/竞品调研与升级_v1.md`，逐仓核验见 `mobile/开源参考项目筛选_v1.md`。**UnoCSS 暂缓**：其配置加载器在 Windows 下把裸盘符路径交给 Node ESM loader 导致构建中止，POSIX 环境可一行恢复（见 vite.config.ts 注释）；样式先用 SCSS。

---

## 9. ceoSaas 侧最小配合清单（非 App 功能，属落地条件）

| # | 配合项 | 落点 |
|---|---|---|
| B1 | 能力富媒体字段：`media_json`（cover/demoGif/demoVideo/highlights/boundary/**demoScript**）+ `show_on_app`/`sort_order` | 迁移 `infra/d1/0053_*` + `/admin/capabilities` 编辑 |
| B2 | 用户面接口 `/mobile/api/*`（boot / capabilities / toggle / binding / join / pay-preorder / order）；**boot 与 capabilities 支持匿名只读** | 独立移动后端 Worker；Pages Function 同域转发（重写为后端 `/api`）+ 限流；匿名/鉴权双态（匿名=公开视图，其余必须带 token） |
| B3 | 支付预下单（复用 SsoPayClient 与 billing 状态机） | api → billing → SSO |
| B4 | 推送（iOS APNs / 安卓厂商通道；可选） | 新模块，P2 |
| B5 | 热更清单与素材托管（Pages/CDN 静态 JSON + 媒体文件） | ✅ 已落地：Cloudflare Pages 项目 `ceobuddy-updates`，`<base>/<version>/version.json` + `assets/**` |

---

## 10. 里程碑与待决策

**里程碑**
- P0：底座 fork + `/mobile/api` boot/capabilities（支持匿名只读）+ 能力大厅静态呈现（含对话式演示卡）+ 「我的」绑定（验证码/SSO）；
- P1：能力开通/关闭、对话与能力胶囊、指纹解锁、8 位码入会、热更新（素材/能力卡片）、推送；
- P2：native 支付、额度页、多组织完善；
- P3：iOS 上架、演示素材流水线、动效打磨、（可选）微信小程序版。

**待拍板**
1. 技术栈最终定：uni-app（推荐）还是 RN？
2. iOS 热更口径：仅资源型（保守）？
3. 是否同出微信小程序版（uni-app 天然支持，影响 P0 范围）？
4. 支付商户资质与 SDK 主体（企业资质 + 开放平台审核周期）？
5. App 命名与图标（CEOBuddy / 总裁助理 / 其他）？

---

## 11. 落地现状与差距（2026-12-31）

**已交付（PR #1，CI 全绿）**
- 端：大厅 / 详情（对话式演示）/ 对话 / 我的四页 + TabBar；session 状态机；`api/client` 契约层（重试、并发 GET 合并、token 生命周期）；游客只读 + mock 兜底；启动缓存（断网优先上次真实数据）。
- 热更：对齐 `weauto/updater.py`——先备份后应用、sha256 校验、rejected 锁定、`restoreUpdate()` 回滚、流式下载进度；清单地址默认指向生产热更源（`ceobuddy-updates.pages.dev/ceobuddy/<version>/version.json`，见 `src/update/feed.ts`），`VITE_UPDATE_MANIFEST` 仅作换源 / 显式禁用；用户数据键不入状态（SKIP_FILES 契约）。
- CI：四条铁律入档；每 PR 产 H5、微信小程序包、WebView 套壳 APK（artifact `ceobuddy-apk`，debug 签名，aapt2/d8/apksigner 全手工流水线）；原生云包 job（`ceobuddy-apk-native`）预留，secrets 缺失显式报错。
- 测试：105 例逻辑单测（含热更真 HTTP 端到端演练）；UI 仍需人工验证。
- 使用门槛：**无需手机号登录**——身份绑定是可选增强，游客即可浏览能力大厅、组织、钱包与设置（§3.1）。

**四条链路的真实状态**
| 链路 | 端上 | 端到端 |
|---|---|---|
| ceoSaas 连通 | ✅ 唯一入口 `https://ceobuddy-mobile.pages.dev/mobile/api`（Pages Function → Service Binding，重写为后端 `/api`；`VITE_API_BASE` 仅本地覆盖） | ✅ **已接通**（生产冒烟 10 步全绿：匿名 bootstrap 真实能力目录、401、匿名设备注册与幂等、绑定、铸码、加入、开关、预下单、查单）；写接口已上线 |
| 热更新 | ✅ 机制齐备 + 生产清单源（v1.3.0 起按版本自动查 `ceobuddy-updates`） | ✅ **已上线**（源：`https://ceobuddy-updates.pages.dev/ceobuddy/<version>/version.json`；应用：`https://ceobuddy-mobile.pages.dev/`；清单与 17 个素材已验证 200 + sha256 全匹配）；回滚演练待 vNext |
| 指纹 | ✅ 本机门禁（SoterAuthentication，生物信息不出设备） | ⚠️ 仅原生基座可用；H5 / 套壳包已在 UI 明示降级（隐藏开关） |
| 绑定 / 分享码 | ✅ joinByCode（输入加入）、generateBindingCode（我的分享码，一键复制）；bindPhone 暂时下线（`phoneBindingEnabled=false`，实现与单测保留） | ✅ 端上闭环；接口经 `https://ceobuddy-mobile.pages.dev/mobile/api` 同域入口上线。登录为可选增强，不阻塞游客使用 |

**本轮修复（2026-12-31）**
1. **版本号单点化**：以 `package.json` 为唯一来源，经 Vite `define` 注入 `__APP_VERSION__`（launcher 用它做热更基准）；CI 打 APK 时读同一字段写 `versionName`——此前 package 0.1.0 / APK 1.0.0 / 热更基准 0.0.0 三处分裂的问题消除。
2. **分享码生成闭环**：补齐 `generateBindingCode()`（云端铸码，端上不派生）+「我的」页「我的分享码」卡片（生成/换一个 + 复制剪贴板）；与 §5.2 语义一致（纯数字码、不带链接）。
3. **指纹平台降级**：非 App 平台（H5 / WebView 套壳）不再展示无法工作的开关，改为明示「仅 App 端」，避免假功能。
4. **联调准备**：新增 `.env.example`（`VITE_API_BASE` / `VITE_UPDATE_MANIFEST`），`.env` 保持 git-ignored。
5. **联调与发版工具链**（`mobile/app/scripts/`）：`saas-mock.mjs` 本地伪后端（实现接口需求文档全部 9 个接口，含匿名设备注册）、`smoke-saas.mjs` 契约冒烟（对 mock 自测 / 对真环境验收两用，10 步）、`release-materials.mjs` 热更素材发版器（生成 `version.json` + sha256 校验清单）；配合交付后端开发的《ceoSaas接口需求_v1.md》。

6. **「我的」页补全（v1.2.0）**：账户概览（身份/当前组织·角色/已开通能力数/数据来源）、离线演示横幅、「版本与更新」卡（版本号、运行平台、接口环境、热更清单状态 + 检查更新/刷新数据）；全部内容对游客可见，绑定入口保留但不作为使用前提。
7. **使用体验补强（v1.3.0）**：大厅搜索（名称/分类/描述）+「已开通」筛选 + 离线横幅点击重试；能力详情收藏（☆/★）与最近使用（本机持久化，存储在用户数据键，不入热更状态）；「我的」同步展示收藏/最近使用并可清空；对话按能力本地存线程（最多 100 条、可清空）；H5/小程序支付只建订单并如实返回未支付、可复制支付链接（不再误报“支付成功”）。

8. **上线（v1.3.0）**：H5 部署至 Cloudflare Pages（`ceobuddy-mobile`，https://ceobuddy-mobile.pages.dev/），热更源独立部署（`ceobuddy-updates`）；对外统一入口为移动端同域 `/mobile/api`（Pages Function → Service Binding，重写为后端 `/api`；旧 `/api` 入口暂作过渡别名）；传输安全加固——更新清单/资源仅允许 HTTPS（本机 loopback 调试除外）、单资源 64MB / 总量 160MB 上限、关闭 APK 明文流量（`usesCleartextTraffic=false`）、非 HTTPS 的 `VITE_API_BASE` 回退到生产地址；修复发版器重复运行残留旧素材与目录多套一层的问题。

9. **云侧设备身份（随本次上线）**：端上新增 `src/device/identity`——本机随机 UUID（非 IMEI/MAC/IDFA，安卓 OAID 仅作单向哈希信号）+ 可选原生锚点（Android MediaStore `DeviceAnchor` / iOS Keychain 桥，CI 套壳包已内置前者）保证卸载重装仍可关联；启动匿名注册 `/devices/register` 换取 30 天设备令牌，后续鉴权请求成对携带 `X-Device-Id` / `X-Device-Token`，409 冲突时去 `device_id` 重签。生物特征与硬件标识仍不上传。

**剩余缺口（需外部输入或拍板）**
- 绑定/分享码/支付等写接口已上线，如需全量联调可提供测试环境或邀请码：`pnpm smoke:saas https://ceobuddy-mobile.pages.dev/mobile/api`；
- 热更源已上线（`ceobuddy-updates`），vNext 需真发一版高于当前版本的素材，演练检测→下载→校验→**回滚**全链路；
- 「一机一码」：端上已具备云侧设备身份（`X-Device-*` + 卸载存活锚点，见本轮第 9 条）；若还需**服务端策略**（限制同一账号设备数、踢除旧设备），属后端配合项（§9-B2 扩展）；
- native 支付 / 推送依赖原生基座（DCloud 授权 + 签名证书），套壳包内 `pay` 的原生分支不可达。

---

## 附：参考

- **呈现参考**：`https://tuptup.top`（ChatBuddy 首页：Hero 对话演示 + 结果卡 + stat-strip + 30 秒 CTA）；同源视觉 token 见 face.tuptup.top `landing.css`（本地副本 `facemarkcloud/cloudflare/dist/landing.css`）
- ceoSaas 设计：`物理能力分层与可见性鉴权_设计实现_v1`、`入会漏斗_广场_设计文档_v1`、`邀请码自助加入与加入审批_设计文档_v1`、`组织形态与成员身份_设计文档_v1`
- 代码：`packages/binding/src/{binding,complete}.ts`、`packages/sso-client/src/pay.ts`、`apps/agent-do/src/recharge-flow.ts`
- weauto：`updater.py`（热更新机制）、`device_id.py`（合规思路参考）
- GitHub 底座候选：§8（star/license/更新时间均于 2026-12-30 经 API 核验）；逐仓筛选报告 `mobile/开源参考项目筛选_v1.md`

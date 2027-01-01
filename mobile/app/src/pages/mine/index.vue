<script setup lang="ts">
import { computed, ref } from "vue";
import TabBar, { type TabName } from "@/components/TabBar.vue";
import { useSessionStore } from "@/store/session";
import * as client from "@/api/client";
import {
  clearRequestLog,
  formatRequestLog,
  getRequestLog,
  subscribeRequestLog,
} from "@/api/requestLog";
import { rechargeAndPay } from "@/api/pay";
import { isAppPlatform, platformName } from "@/api/platform";
import { manifestUrl, runUpdateCheck } from "@/update";
import {
  clearRecent,
  loadFavorites,
  loadRecent,
  saveFavorites,
  saveRecent,
  touchRecent,
  type RecentEntry,
} from "@/store/library";
import type { PayChannel } from "@/types";

const store = useSessionStore();
const state = store.state;

// 开发阶段接口请求采集（仅 dev 构建显示；生产不展示、不收集）。
const isDevBuild = Boolean(import.meta.env.DEV);
const devLogOpen = ref(false);
const devLogText = ref("");
let stopRequestLogSubscription: (() => void) | null = null;

function openDevLog() {
  devLogText.value = formatRequestLog(getRequestLog());
  devLogOpen.value = true;
  // 打开期间新请求实时追加；关闭时退订，避免面板长期持有回调。
  stopRequestLogSubscription = subscribeRequestLog((entries) => {
    devLogText.value = formatRequestLog(entries);
  });
}

function closeDevLog() {
  devLogOpen.value = false;
  stopRequestLogSubscription?.();
  stopRequestLogSubscription = null;
}

async function copyDevLog() {
  uni.setClipboardData({ data: devLogText.value || "暂无接口请求" });
  uni.showToast({ title: "请求记录已复制", icon: "none" });
}

function clearDevLog() {
  clearRequestLog();
  devLogText.value = "";
  uni.showToast({ title: "请求记录已清空", icon: "none" });
}

// SoterAuthentication is a plus.* capability: it exists only in a native uni-app shell.
// In H5 / the WebView APK the honest answer is to hide the switch and say why.
const biometricsAvailable = isAppPlatform();

// Everything here is readable without a token: identity is optional, while the catalog,
// wallet and organizations come from the anonymous bootstrap (§3.1).
const enabledCapabilities = computed(() => state.capabilities.filter((item) => item.enabled));
const currentOrg = computed(() => state.organizations.find((org) => org.id === state.currentOrgId));
const appVersion = __APP_VERSION__;
// 手机号 / 短信绑定入口暂时下线：保留实现与单测，便于后续恢复；SSO 登录不受影响。
const phoneBindingEnabled = false;
const updateManifest = manifestUrl(appVersion);
const updateConfigured = Boolean(updateManifest);
// Shows which host the launch check reads (production feed unless overridden by env).
const updateHost = computed(() => {
  try {
    return new URL(updateManifest).host;
  } catch {
    return "";
  }
});
const apiHost = client.API_BASE.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
const dataSource = computed(() => (state.offline ? "离线演示数据" : "云端实时数据"));

// Device-side library (guest-safe): starred capabilities and the last ones opened.
const favorites = ref<string[]>(loadFavorites());
const recent = ref<RecentEntry[]>(loadRecent());

function openDetail(id: string) {
  const item = state.capabilities.find((entry) => entry.id === id);
  if (!item) return;
  const next = touchRecent(recent.value, { id: item.id, name: item.name });
  saveRecent(next);
  recent.value = next;
  uni.navigateTo({ url: `/pages/detail/index?id=${item.id}` });
}

function favoriteName(id: string) {
  return state.capabilities.find((item) => item.id === id)?.name ?? id;
}

function removeFavorite(id: string) {
  const next = favorites.value.filter((item) => item !== id);
  saveFavorites(next);
  favorites.value = next;
}

function resetRecent() {
  clearRecent();
  recent.value = [];
  uni.showToast({ title: "最近使用已清空", icon: "none" });
}

const phone = ref("");
const code = ref("");
const inviteCode = ref("");
const paying = ref(false);
const myCode = ref("");

const tiers: { label: string; amountFen: number }[] = [
  { label: "¥30", amountFen: 3000 },
  { label: "¥100", amountFen: 10000 },
  { label: "¥300", amountFen: 30000 },
];

function requestSms() {
  if (!/^1\d{10}$/.test(phone.value)) {
    uni.showToast({ title: "先填 11 位手机号", icon: "none" });
    return;
  }
  // The code is generated and sent by the cloud; this only reflects the request.
  uni.showToast({ title: "验证码已发送（演示）", icon: "none" });
}

async function bind() {
  if (!/^1\d{10}$/.test(phone.value) || code.value.length < 4) {
    uni.showToast({ title: "填写手机号与验证码", icon: "none" });
    return;
  }
  try {
    await store.bindWithPhone(phone.value, code.value);
    code.value = "";
  } catch (error) {
    uni.showToast({
      title: error instanceof Error ? error.message : "绑定失败",
      icon: "none",
    });
  }
}

async function sso() {
  // 云端按手机号归一到同一个人：没有登记手机号就无法完成 SSO，不能凭空造一个身份。
  if (!state.phone) {
    uni.showToast({ title: "请先绑定手机号再一键登录", icon: "none" });
    return;
  }
  try {
    await store.bindWithSso("wechat", state.phone);
  } catch (error) {
    uni.showToast({
      title: error instanceof Error ? error.message : "登录失败",
      icon: "none",
    });
  }
}

async function join() {
  if (!/^\d{8}$/.test(inviteCode.value)) {
    uni.showToast({ title: "输入 8 位数字邀请码", icon: "none" });
    return;
  }
  try {
    const result = await client.joinByCode(inviteCode.value);
    const first = result.organizations[0];
    uni.showToast({
      title: first ? `已申请加入 ${first.name}` : "已提交申请",
      icon: "none",
    });
    inviteCode.value = "";
    await store.bootstrap();
  } catch (error) {
    uni.showToast({
      title: error instanceof Error ? error.message : "邀请码无效",
      icon: "none",
    });
  }
}

async function createCode() {
  if (!state.token) {
    uni.showToast({ title: "先绑定身份再生成分享码", icon: "none" });
    return;
  }
  try {
    const result = await client.generateBindingCode();
    myCode.value = result.code;
    // Minting and copying in one tap: the code is only useful if it reaches a chat app.
    uni.setClipboardData({ data: result.code });
    uni.showToast({ title: `分享码 ${result.code} 已复制`, icon: "none" });
  } catch (error) {
    uni.showToast({
      title: error instanceof Error ? error.message : "生成失败",
      icon: "none",
    });
  }
}

async function onFingerprintChange(event: Event) {
  // uni-app types the switch change handler with a generic Event; the payload lives in
  // detail.value at runtime.
  const on = (event as unknown as { detail?: { value?: boolean } }).detail?.value ?? false;
  if (on && !state.token) {
    uni.showToast({ title: "先绑定身份再开启指纹解锁", icon: "none" });
    return;
  }
  client.storage.setFingerprintEnabled(on);
  state.fingerprintEnabled = on;
  if (on) {
    const ok = await store.unlockWithBiometrics();
    state.fingerprintEnabled = ok;
    client.storage.setFingerprintEnabled(ok);
  }
}

async function pay(tier: { label: string; amountFen: number }) {
  if (paying.value) return;
  const channels = ["微信", "支付宝"];
  uni.showActionSheet({
    itemList: channels,
    success: async (choice) => {
      const channel: PayChannel = choice.tapIndex === 0 ? "wxpay" : "alipay";
      paying.value = true;
      try {
        const result = await rechargeAndPay(tier.amountFen, channel);
        if (result.paid) {
          uni.showToast({ title: `${tier.label} 支付成功`, icon: "none" });
          await store.bootstrap();
        } else {
          // H5 / 小程序：只创建了订单，不能说“已支付”。
          uni.showToast({ title: "订单已创建，支付完成后自动到账", icon: "none" });
        }
      } catch (error) {
        uni.showToast({
          title: error instanceof Error ? error.message : "支付未完成",
          icon: "none",
        });
      } finally {
        paying.value = false;
      }
    },
  });
}

async function refresh() {
  await store.bootstrap();
  uni.showToast({ title: "已刷新为最新数据", icon: "none" });
}

/** Manual hot-update check (§5.4). The launch check is silent; this gives a visible answer,
 * including the honest "no manifest configured yet". */
async function checkUpdate() {
  const outcome = await runUpdateCheck(appVersion);
  if (!outcome) {
    uni.showToast({ title: "未配置热更清单，当前为整包版本", icon: "none" });
    return;
  }
  if (outcome.status === "updated") {
    uni.showToast({ title: `已取到 v${outcome.version}，重启后生效`, icon: "none" });
    return;
  }
  if (outcome.status === "rejected" || outcome.status === "failed") {
    uni.showToast({ title: "检查更新失败，稍后再试", icon: "none" });
    return;
  }
  uni.showToast({ title: `当前已是最新版本 v${outcome.version}`, icon: "none" });
}

function navigate(tab: TabName) {
  if (tab === "mine") return;
  uni.reLaunch({ url: `/pages/${tab}/index` });
}
</script>

<template>
  <view class="page">
    <view class="profile card">
      <view class="avatar">{{ state.phone ? state.phone.slice(-2) : "访" }}</view>
      <view class="who">
        <text class="name">{{ state.phone ? `已绑定 ${state.phone}` : "游客（先看后用）" }}</text>
        <text class="hint">{{
          state.phone ? "指纹解锁只开本地门锁" : "绑定后开通能力、加入组织、充值"
        }}</text>
      </view>
    </view>

    <view v-if="state.bootstrapped && state.offline" class="banner">
      离线示例：展示公开演示内容，联网后自动恢复真实数据
    </view>

    <!-- Guest-safe summary: identity is optional here, everything else comes from the
         anonymous bootstrap and stays readable without a phone number. -->
    <view class="card">
      <text class="card-title">账户概览</text>
      <view class="kv">
        <text class="kv-key">身份</text>
        <text class="kv-value">
          {{ state.phone ? `已绑定 ${state.phone}` : "游客（无需登录，先看后用）" }}
        </text>
      </view>
      <view class="kv">
        <text class="kv-key">当前组织</text>
        <text class="kv-value">
          {{ currentOrg ? `${currentOrg.name} · ${currentOrg.role}` : "未加入组织" }}
        </text>
      </view>
      <view class="kv">
        <text class="kv-key">已开通能力</text>
        <text class="kv-value"
          >{{ enabledCapabilities.length }} / {{ state.capabilities.length }}</text
        >
      </view>
      <view class="kv">
        <text class="kv-key">数据来源</text>
        <text class="kv-value">{{ dataSource }}</text>
      </view>
      <view v-if="enabledCapabilities.length" class="chips">
        <text v-for="item in enabledCapabilities" :key="item.id" class="chip">{{ item.name }}</text>
      </view>
    </view>

    <!-- Device-side library: both lists work for guests and survive restarts. -->
    <view class="card">
      <text class="card-title">我的收藏</text>
      <view v-for="id in favorites" :key="id" class="line" @tap="openDetail(id)">
        <text class="line-name">{{ favoriteName(id) }}</text>
        <text class="line-action" @tap.stop="removeFavorite(id)">✕</text>
      </view>
      <text v-if="!favorites.length" class="hint"
        >还没有收藏。到能力详情页点「☆ 收藏」，常用能力会收在这里。</text
      >
    </view>

    <view v-if="recent.length" class="card">
      <view class="card-head">
        <text class="card-title">最近使用</text>
        <text class="link" @tap="resetRecent">清空</text>
      </view>
      <view class="chips">
        <text v-for="item in recent" :key="item.id" class="chip" @tap="openDetail(item.id)">
          {{ item.name || item.id }}
        </text>
      </view>
    </view>

    <!-- 手机号 / 短信绑定暂时下线：把 phoneBindingEnabled 改回 true 即可恢复。 -->
    <view v-if="phoneBindingEnabled && !state.phone" class="card">
      <text class="card-title">绑定身份</text>
      <input v-model="phone" class="field" type="number" placeholder="手机号" maxlength="11" />
      <view class="row">
        <input v-model="code" class="field" type="number" placeholder="短信验证码" maxlength="6" />
        <button class="mini" @tap="requestSms">获取验证码</button>
      </view>
      <button class="primary" @tap="bind">绑定</button>
    </view>
    <view v-if="!phoneBindingEnabled && !state.phone" class="card">
      <text class="card-title">绑定身份</text>
      <button class="ghost" @tap="sso">一键登录（SSO）</button>
    </view>

    <view class="card">
      <text class="card-title">加入组织 · 8 位邀请码</text>
      <view class="row">
        <input
          v-model="inviteCode"
          class="field"
          type="number"
          placeholder="输入 8 位数字码"
          maxlength="8"
        />
        <button class="mini" @tap="join">申请加入</button>
      </view>
      <view
        v-for="org in state.organizations"
        :key="org.id"
        class="org-line"
        @tap="store.switchOrganization(org.id)"
      >
        <text>{{ org.name }}（{{ org.role }}）</text>
        <text v-if="org.status === 'applying'" class="org-applying">审核中</text>
        <text v-else-if="org.id === state.currentOrgId" class="org-current">当前</text>
      </view>
    </view>

    <view v-if="state.token" class="card">
      <text class="card-title">我的分享码</text>
      <view class="row">
        <text class="field code">{{ myCode || "生成后展示" }}</text>
        <button class="mini" @tap="createCode">{{ myCode ? "换一个" : "生成" }}</button>
      </view>
    </view>

    <view class="card">
      <text class="card-title">钱包</text>
      <view class="wallet">
        <view>
          <text class="wallet-value">{{ state.wallet.remaining_msgs }}</text>
          <text class="wallet-label">今日剩余条数</text>
        </view>
        <view>
          <text class="wallet-value">{{ state.wallet.limit_msgs }}</text>
          <text class="wallet-label">今日上限</text>
        </view>
        <view>
          <text class="wallet-value">{{ state.wallet.used_msgs }}</text>
          <text class="wallet-label">今日已用</text>
        </view>
      </view>
      <view class="tiers">
        <view v-for="tier in tiers" :key="tier.amountFen" class="tier" @tap="pay(tier)">
          <text class="tier-label">{{ tier.label }}</text>
          <text class="tier-gift">充值</text>
        </view>
      </view>
    </view>

    <view class="card">
      <text class="card-title">版本与更新</text>
      <view class="kv">
        <text class="kv-key">当前版本</text>
        <text class="kv-value">v{{ appVersion }}</text>
      </view>
      <view class="kv">
        <text class="kv-key">运行平台</text>
        <text class="kv-value">
          {{ platformName() }}
          <text v-if="!biometricsAvailable" class="hint">（无生物识别）</text>
        </text>
      </view>
      <view class="kv">
        <text class="kv-key">接口环境</text>
        <text class="kv-value">{{ apiHost }}</text>
      </view>
      <view class="kv">
        <text class="kv-key">热更清单</text>
        <text class="kv-value">
          {{ updateConfigured ? `已配置 · ${updateHost}` : "未配置（整包发布）" }}
        </text>
      </view>
      <view class="actions">
        <button class="mini" @tap="checkUpdate">检查更新</button>
        <button class="mini" @tap="refresh">刷新数据</button>
        <button v-if="isDevBuild" class="mini" @tap="openDevLog">接口请求</button>
      </view>
    </view>

    <!-- 开发阶段请求采集面板：自动收集 sendOnce 的每个调用；生产构建不渲染。 -->
    <view v-if="devLogOpen" class="dev-mask" @tap="closeDevLog">
      <view class="dev-panel" @tap.stop>
        <text class="card-title">接口请求记录</text>
        <text class="hint">仅开发构建展示；最多 200 条，不含请求体、鉴权头与令牌。</text>
        <scroll-view class="dev-log" scroll-y>
          <text class="dev-line">{{ devLogText || "暂无接口请求" }}</text>
        </scroll-view>
        <view class="actions">
          <button class="mini" @tap="copyDevLog">复制</button>
          <button class="mini" @tap="clearDevLog">清空</button>
          <button class="mini" @tap="closeDevLog">关闭</button>
        </view>
      </view>
    </view>

    <view v-if="state.phone" class="card switches">
      <view class="switch-line">
        <text>指纹解锁{{ biometricsAvailable ? "" : "（仅 App 端）" }}</text>
        <switch
          v-if="biometricsAvailable"
          :checked="state.fingerprintEnabled"
          @change="onFingerprintChange"
        />
        <text v-else class="hint">H5 / 套壳包无生物识别能力</text>
      </view>
      <button class="danger" @tap="store.signOut()">退出登录</button>
    </view>

    <TabBar active="mine" @navigate="navigate" />
  </view>
</template>

<style scoped lang="scss">
.page {
  min-height: 100vh;
  padding: 24rpx 24rpx 170rpx;
  background: #0b0d12;
}

.card {
  margin-bottom: 24rpx;
  padding: 28rpx;
  border-radius: 20rpx;
  background: rgb(255 255 255 / 5%);
}

.profile {
  display: flex;
  align-items: center;
  gap: 24rpx;
}

.avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 96rpx;
  height: 96rpx;
  border-radius: 50%;
  background: linear-gradient(135deg, #2f6bff, #7aa5ff);
  font-size: 32rpx;
  color: #fff;
}

.who {
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.name {
  font-size: 30rpx;
  font-weight: 600;
  color: #fff;
}

.hint {
  font-size: 22rpx;
  color: #94a3b8;
}

.card-title {
  display: block;
  margin-bottom: 16rpx;
  font-size: 28rpx;
  font-weight: 700;
  color: #fff;
}

.field {
  height: 80rpx;
  margin-bottom: 16rpx;
  padding: 0 20rpx;
  border-radius: 12rpx;
  background: rgb(255 255 255 / 8%);
  font-size: 28rpx;
  color: #fff;
}

.code {
  flex: 1;
  margin-bottom: 0;
  text-align: center;
  letter-spacing: 6rpx;
  color: #93c5fd;
}

.row {
  display: flex;
  gap: 16rpx;
  align-items: center;
}

.mini {
  width: 180rpx;
  height: 80rpx;
  border-radius: 12rpx;
  background: rgb(96 165 250 / 16%);
  color: #93c5fd;
  font-size: 26rpx;
  line-height: 80rpx;
}

.primary {
  height: 80rpx;
  margin-top: 8rpx;
  border-radius: 12rpx;
  background: #2f6bff;
  color: #fff;
  font-size: 28rpx;
  line-height: 80rpx;
}

.ghost {
  height: 80rpx;
  margin-top: 16rpx;
  border-radius: 12rpx;
  background: rgb(255 255 255 / 10%);
  color: #e5e7eb;
  font-size: 28rpx;
  line-height: 80rpx;
}

.banner {
  margin-bottom: 24rpx;
  padding: 16rpx 20rpx;
  border-radius: 12rpx;
  background: rgb(251 191 36 / 12%);
  font-size: 22rpx;
  color: #fbbf24;
}

.kv {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 24rpx;
  padding: 16rpx 0;
  border-top: 1rpx solid rgb(255 255 255 / 8%);
  font-size: 26rpx;
}

.kv-key {
  flex-shrink: 0;
  color: #94a3b8;
}

.kv-value {
  text-align: right;
  color: #e5e7eb;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.card-head .card-title {
  margin-bottom: 0;
}

.link {
  font-size: 24rpx;
  color: #93c5fd;
}

.line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 18rpx 0;
  border-top: 1rpx solid rgb(255 255 255 / 8%);
}

.line-name {
  font-size: 26rpx;
  color: #e5e7eb;
}

.line-action {
  padding: 4rpx 12rpx;
  font-size: 24rpx;
  color: #94a3b8;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
  margin-top: 16rpx;
}

.chip {
  padding: 6rpx 18rpx;
  border-radius: 999rpx;
  background: rgb(96 165 250 / 16%);
  font-size: 22rpx;
  color: #93c5fd;
}

.actions {
  display: flex;
  gap: 16rpx;
  margin-top: 16rpx;
}

.actions .mini {
  flex: 1;
  width: auto;
  margin-bottom: 0;
}

.org-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18rpx 0;
  border-top: 1rpx solid rgb(255 255 255 / 8%);
  font-size: 26rpx;
  color: #cbd5e1;
}

.org-current {
  padding: 4rpx 16rpx;
  border-radius: 999rpx;
  background: rgb(96 165 250 / 16%);
  font-size: 22rpx;
  color: #93c5fd;
}

.org-applying {
  padding: 4rpx 16rpx;
  border-radius: 999rpx;
  background: rgb(251 191 36 / 16%);
  font-size: 22rpx;
  color: #fbbf24;
}

.wallet {
  display: flex;
  gap: 48rpx;
  margin-bottom: 20rpx;

  view {
    display: flex;
    flex-direction: column;
  }
}

.wallet-value {
  font-size: 34rpx;
  font-weight: 700;
  color: #fff;
}

.wallet-label {
  font-size: 22rpx;
  color: #94a3b8;
}

.tiers {
  display: flex;
  gap: 16rpx;
}

.tier {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4rpx;
  padding: 20rpx 0;
  border: 2rpx solid rgb(255 255 255 / 12%);
  border-radius: 12rpx;
}

.tier-label {
  font-size: 30rpx;
  font-weight: 600;
  color: #fff;
}

.tier-gift {
  font-size: 20rpx;
  color: #4ade80;
}

.switch-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 28rpx;
  color: #fff;
}

.danger {
  height: 80rpx;
  margin-top: 24rpx;
  border-radius: 12rpx;
  background: rgb(248 113 113 / 12%);
  color: #fca5a5;
  font-size: 28rpx;
  line-height: 80rpx;
}

.dev-mask {
  position: fixed;
  z-index: 100;
  inset: 0;
  display: flex;
  align-items: flex-end;
  background: rgb(0 0 0 / 60%);
}

.dev-panel {
  width: 100%;
  max-height: 72vh;
  padding: 28rpx;
  border-radius: 20rpx 20rpx 0 0;
  background: #15181f;
}

.dev-log {
  height: 48vh;
  margin: 16rpx 0;
  padding: 20rpx;
  border-radius: 12rpx;
  background: rgb(255 255 255 / 6%);
}

.dev-line {
  display: block;
  font-family: monospace;
  font-size: 20rpx;
  white-space: pre-wrap;
  word-break: break-all;
  color: #cbd5e1;
}
</style>

<script setup lang="ts">
import { ref } from "vue";
import TabBar, { type TabName } from "@/components/TabBar.vue";
import { useSessionStore } from "@/store/session";
import * as client from "@/api/client";
import { rechargeAndPay } from "@/api/pay";
import { isAppPlatform } from "@/api/platform";
import type { PayChannel } from "@/types";

const store = useSessionStore();
const state = store.state;
// SoterAuthentication is a plus.* capability: it exists only in a native uni-app shell.
// In H5 / the WebView APK the honest answer is to hide the switch and say why.
const biometricsAvailable = isAppPlatform();

const phone = ref("");
const code = ref("");
const inviteCode = ref("");
const paying = ref(false);
const myCode = ref("");

const tiers: { label: string; amountFen: number; gift: string }[] = [
  { label: "¥30", amountFen: 3000, gift: "赠 3 元" },
  { label: "¥100", amountFen: 10000, gift: "赠 15 元" },
  { label: "¥300", amountFen: 30000, gift: "赠 60 元" },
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
  try {
    await store.bindWithSso("wechat");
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

async function pay(tier: { label: string; amountFen: number; gift: string }) {
  if (paying.value) return;
  const channels = ["微信", "支付宝"];
  uni.showActionSheet({
    itemList: channels,
    success: async (choice) => {
      const channel: PayChannel = choice.tapIndex === 0 ? "wxpay" : "alipay";
      paying.value = true;
      try {
        await rechargeAndPay(tier.amountFen, channel);
        uni.showToast({ title: `${tier.label} 支付成功`, icon: "none" });
        await store.bootstrap();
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

    <view v-if="!state.phone" class="card">
      <text class="card-title">绑定身份</text>
      <input v-model="phone" class="field" type="number" placeholder="手机号" maxlength="11" />
      <view class="row">
        <input v-model="code" class="field" type="number" placeholder="短信验证码" maxlength="6" />
        <button class="mini" @tap="requestSms">获取验证码</button>
      </view>
      <button class="primary" @tap="bind">绑定</button>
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
        <text v-if="org.id === state.currentOrgId" class="org-current">当前</text>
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
          <text class="wallet-value">¥{{ (state.wallet.balanceFen / 100).toFixed(2) }}</text>
          <text class="wallet-label">余额</text>
        </view>
        <view>
          <text class="wallet-value">¥{{ (state.wallet.todayRemainingFen / 100).toFixed(2) }}</text>
          <text class="wallet-label">今日剩余</text>
        </view>
      </view>
      <view class="tiers">
        <view v-for="tier in tiers" :key="tier.amountFen" class="tier" @tap="pay(tier)">
          <text class="tier-label">{{ tier.label }}</text>
          <text class="tier-gift">{{ tier.gift }}</text>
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
</style>

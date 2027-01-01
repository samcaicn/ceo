<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useSessionStore } from "@/store/session";
import * as client from "@/api/client";
import { remainingFrom, shareText } from "@/org/invite";

const store = useSessionStore();
const state = store.state;

// 未登录不生成、不展示：邀请码接口需要鉴权。
const needsLogin = computed(() => !state.token);

const code = ref("");
const generatedAt = ref<number | null>(null);
const now = ref(Date.now());
const busy = ref(false);

const remaining = computed(() =>
  generatedAt.value === null ? null : remainingFrom(generatedAt.value, now.value),
);
const expired = computed(() => remaining.value?.expired ?? false);
const channelsDisabled = computed(() => !code.value || expired.value || busy.value);

let timer: ReturnType<typeof setInterval> | null = null;

function startTicker() {
  stopTicker();
  // 与原生一致：每 30s 刷一次剩余时间（本机时钟可能不准，但 TTL 只有展示意义）。
  timer = setInterval(() => {
    now.value = Date.now();
  }, 30_000);
}

function stopTicker() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

async function generate() {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await client.generateBindingCode();
    code.value = result.code;
    generatedAt.value = Date.now();
    now.value = generatedAt.value;
    startTicker();
  } catch (error) {
    uni.showToast({
      title: error instanceof Error ? error.message : "生成失败",
      icon: "none",
    });
  } finally {
    busy.value = false;
  }
}

async function copyCode() {
  if (channelsDisabled.value) return;
  uni.setClipboardData({
    data: code.value,
    success: () => uni.showToast({ title: "邀请码已复制", icon: "none" }),
  });
}

// H5 无法直接调起微信分享（那是原生能力）：如实复制并指路，不假装成功。
function shareWeChat() {
  if (channelsDisabled.value) return;
  const text = shareText(code.value);
  uni.setClipboardData({
    data: text,
    success: () =>
      uni.showToast({ title: "已复制文案，去微信粘贴发送", icon: "none" }),
  });
}

async function shareMore() {
  if (channelsDisabled.value) return;
  const text = shareText(code.value);
  const nav = navigator as Navigator & {
    share?: (data: { title?: string; text?: string }) => Promise<void>;
  };
  if (typeof nav.share === "function") {
    try {
      await nav.share({ title: "CEOBuddy 邀请码", text });
      return;
    } catch {
      // 用户取消或环境不支持：落到复制，不报错打扰。
    }
  }
  uni.setClipboardData({
    data: text,
    success: () => uni.showToast({ title: "已复制文案", icon: "none" }),
  });
}

function goMine() {
  uni.switchTab({ url: "/pages/mine/index" });
}

onMounted(() => {
  if (state.token && !code.value) void generate();
  startTicker();
});

onUnmounted(stopTicker);
</script>

<template>
  <view class="page">
    <view class="card">
      <text class="card-title">分享邀请码</text>

      <view v-if="needsLogin" class="gate">
        <text class="hint">先绑定身份再生成邀请码。</text>
        <button class="ghost" @tap="goMine">去绑定</button>
      </view>

      <template v-else>
        <text class="label">我的邀请码</text>
        <text class="code">{{ code || "生成后展示" }}</text>

        <text v-if="!code" class="hint">生成后即可分享给同事，输入即可加入你的企业。</text>
        <template v-else-if="remaining">
          <text class="validity" :class="{ expired }">
            {{
              remaining.expired
                ? "已过期，请重新生成"
                : `有效期剩余 ${remaining.days} 天 ${remaining.hours} 小时 ${remaining.minutes} 分`
            }}
          </text>
          <text class="hint">自生成起 7 天内有效，过期后需重新生成。</text>
        </template>

        <button class="primary" :disabled="busy" @tap="generate">
          {{ code ? "换一个" : "生成邀请码" }}
        </button>

        <text class="label channels-title">分享到</text>
        <view class="channels">
          <button class="mini" :disabled="channelsDisabled" @tap="copyCode">复制</button>
          <button class="mini" :disabled="channelsDisabled" @tap="shareWeChat">微信</button>
          <button class="mini" :disabled="channelsDisabled" @tap="shareMore">更多</button>
        </view>
        <text class="hint">分享内容只含数字邀请码，不含任何链接。</text>
      </template>
    </view>
  </view>
</template>

<style scoped lang="scss">
.page {
  min-height: 100vh;
  padding: 24rpx;
  background: #0b0d12;
}

.card {
  padding: 28rpx;
  border-radius: 20rpx;
  background: rgb(255 255 255 / 5%);
}

.card-title {
  display: block;
  margin-bottom: 20rpx;
  font-size: 30rpx;
  font-weight: 700;
  color: #fff;
}

.label {
  display: block;
  margin-bottom: 12rpx;
  font-size: 24rpx;
  color: #94a3b8;
}

.channels-title {
  margin-top: 24rpx;
}

.code {
  display: block;
  margin: 16rpx 0;
  text-align: center;
  letter-spacing: 8rpx;
  font-size: 52rpx;
  font-weight: 700;
  color: #93c5fd;
}

.hint {
  display: block;
  margin-top: 12rpx;
  font-size: 22rpx;
  color: #94a3b8;
}

.validity {
  display: block;
  margin-top: 12rpx;
  font-size: 24rpx;
  color: #4ade80;
}

.validity.expired {
  color: #fca5a5;
}

.gate {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
  align-items: flex-start;
}

.primary {
  height: 84rpx;
  margin-top: 24rpx;
  border-radius: 12rpx;
  background: #2f6bff;
  color: #fff;
  font-size: 28rpx;
  line-height: 84rpx;

  &[disabled] {
    opacity: 0.4;
  }
}

.channels {
  display: flex;
  gap: 16rpx;
  margin-top: 16rpx;
}

.mini {
  flex: 1;
  height: 80rpx;
  border-radius: 12rpx;
  background: rgb(96 165 250 / 16%);
  color: #93c5fd;
  font-size: 26rpx;
  line-height: 80rpx;

  &[disabled] {
    opacity: 0.4;
  }
}

.ghost {
  height: 80rpx;
  border-radius: 12rpx;
  background: rgb(255 255 255 / 10%);
  color: #e5e7eb;
  font-size: 28rpx;
  line-height: 80rpx;
}
</style>

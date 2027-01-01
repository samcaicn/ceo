<script setup lang="ts">
import { computed, ref } from "vue";
import { onLoad, onPullDownRefresh } from "@dcloudio/uni-app";
import CapabilityCard from "@/components/CapabilityCard.vue";
import TabBar, { type TabName } from "@/components/TabBar.vue";
import { useSessionStore } from "@/store/session";
import type { Capability } from "@/types";

const store = useSessionStore();
const state = store.state;

const activeCategory = ref("全部");
const query = ref("");

onLoad(() => {
  if (!state.bootstrapped) void store.bootstrap();
});

onPullDownRefresh(async () => {
  await store.bootstrap();
  uni.stopPullDownRefresh();
});

// "已开通" is a cross-category lens, not a capability category of its own.
const categories = computed(() => {
  const seen = new Set(state.capabilities.map((item) => item.category));
  return ["全部", "已开通", ...seen];
});

/** Case-insensitive match over the fields a user would actually remember. */
function matchesQuery(item: Capability, text: string): boolean {
  if (!text) return true;
  const haystack = `${item.name} ${item.category} ${item.description}`.toLowerCase();
  return haystack.includes(text.toLowerCase());
}

const visible = computed(() => {
  const category = activeCategory.value;
  const text = query.value.trim();
  return state.capabilities.filter((item) => {
    if (category === "已开通" && !item.enabled) return false;
    if (category !== "全部" && category !== "已开通" && item.category !== category) return false;
    return matchesQuery(item, text);
  });
});

const isSearching = computed(() => query.value.trim().length > 0);
const resultText = computed(() => `找到 ${visible.value.length} 个能力`);

const enabledCount = computed(() => state.capabilities.filter((item) => item.enabled).length);

// While the first bootstrap is in flight, show placeholders rather than a flash of empty
// content; once it is done, an empty category gets its own explanation.
const isLoading = computed(() => !state.bootstrapped);
const isEmpty = computed(() => state.bootstrapped && visible.value.length === 0);

// 额度口径为「今日剩余可发送条数」，唯一事实源在云端 billing quotas.free_msgs。
const todayText = computed(() => `${state.wallet.remaining_msgs}`);

const currentOrg = computed(
  () => state.organizations.find((org) => org.id === state.currentOrgId)?.name ?? "未加入组织",
);

function chooseCategory(category: string) {
  activeCategory.value = category;
}

function clearQuery() {
  query.value = "";
}

/** Offline banner doubles as the retry affordance: one tap re-reads the cloud. */
function retry() {
  if (!state.bootstrapped) return;
  void store.bootstrap().then(() => {
    if (state.offline) uni.showToast({ title: "仍连不上云端，稍后再试", icon: "none" });
  });
}

function openOrgSheet() {
  const names = state.organizations.map((org) => org.name);
  if (names.length === 0) {
    uni.showToast({ title: "还没有组织，去「我的」输入邀请码", icon: "none" });
    return;
  }
  uni.showActionSheet({
    itemList: names,
    success: (res) => {
      const org = state.organizations[res.tapIndex];
      if (org) store.switchOrganization(org.id);
    },
  });
}

function openDetail(id: string) {
  uni.navigateTo({ url: `/pages/detail/index?id=${id}` });
}

function navigate(tab: TabName) {
  if (tab === "index") return;
  uni.reLaunch({ url: `/pages/${tab}/index` });
}
</script>

<template>
  <view class="page">
    <view class="topbar">
      <view class="brand">
        <text class="logo">CEOBuddy</text>
        <text class="slogan">你公司的 AI 能力，随手即用</text>
      </view>
      <view class="org" @tap="openOrgSheet">
        <text class="org-name">{{ currentOrg }}</text>
        <text class="org-arrow">▾</text>
      </view>
    </view>

    <view v-if="state.bootstrapped && state.offline" class="offline-bar" @tap="retry">
      离线示例：当前展示公开演示内容，联网后自动恢复真实数据（点击重试）
    </view>

    <view class="stats">
      <view class="stat">
        <text class="stat-value">{{ enabledCount }}</text>
        <text class="stat-label">已开通能力</text>
      </view>
      <view class="stat">
        <text class="stat-value">{{ todayText }}</text>
        <text class="stat-label">今日剩余条数</text>
      </view>
    </view>

    <view class="search">
      <input
        v-model="query"
        class="search-input"
        type="text"
        confirm-type="search"
        placeholder="搜索能力名称 / 分类 / 描述"
      />
      <text v-if="isSearching" class="search-clear" @tap="clearQuery">✕</text>
    </view>

    <scroll-view scroll-x class="categories">
      <text
        v-for="category in categories"
        :key="category"
        class="cat"
        :class="{ on: activeCategory === category }"
        @tap="chooseCategory(category)"
      >
        {{ category }}
      </text>
    </scroll-view>

    <text v-if="isSearching" class="result-count">{{ resultText }}</text>

    <view v-if="isLoading" class="feed">
      <view v-for="n in 3" :key="n" class="skeleton-card">
        <view class="skeleton skeleton-cover" />
        <view class="skeleton-body">
          <view class="skeleton skeleton-line" />
          <view class="skeleton skeleton-line short" />
        </view>
      </view>
    </view>

    <view v-else-if="isEmpty" class="empty">
      <text class="empty-title">这个分类下暂时没有能力</text>
      <text class="empty-hint">切回「全部」，或到「我的」绑定组织后查看</text>
    </view>

    <!-- One full-screen cover at a time: the feed reads like a media app, not a settings list. -->
    <view v-else class="feed">
      <CapabilityCard
        v-for="capability in visible"
        :key="capability.id"
        :capability="capability"
        @select="openDetail"
      />
    </view>

    <TabBar active="index" @navigate="navigate" />
  </view>
</template>

<style scoped lang="scss">
.page {
  min-height: 100vh;
  padding: 24rpx 24rpx 170rpx;
  background: #0b0d12;
}

.topbar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24rpx;
  padding: 16rpx 8rpx 8rpx;
}

.brand {
  flex: 1;
}

.logo {
  display: inline-block;
  padding: 6rpx 16rpx;
  border-radius: 999rpx;
  background: linear-gradient(135deg, #2f6bff, #7aa5ff);
  font-size: 20rpx;
  font-weight: 700;
  color: #fff;
}

.slogan {
  display: block;
  margin-top: 14rpx;
  font-size: 40rpx;
  font-weight: 800;
  line-height: 1.25;
  color: #fff;
}

.org {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8rpx;
  margin-top: 12rpx;
  padding: 12rpx 20rpx;
  border-radius: 999rpx;
  background: rgb(255 255 255 / 8%);

  text {
    font-size: 22rpx;
    color: #e5e7eb;
  }
}

.stats {
  display: flex;
  gap: 20rpx;
  margin: 20rpx 8rpx 0;
}

.stat {
  flex: 1;
  padding: 20rpx 24rpx;
  border-radius: 18rpx;
  background: rgb(255 255 255 / 6%);

  text {
    display: block;
  }
}

.stat-value {
  font-size: 34rpx;
  font-weight: 800;
  color: #fff;
}

.stat-label {
  margin-top: 4rpx;
  font-size: 20rpx;
  color: #94a3b8;
}

.offline-bar {
  margin: 8rpx 8rpx 0;
  padding: 12rpx 20rpx;
  border-radius: 10rpx;
  background: rgb(251 191 36 / 12%);
  font-size: 22rpx;
  color: #fbbf24;
}

.search {
  display: flex;
  align-items: center;
  gap: 16rpx;
  margin: 20rpx 8rpx 0;
  padding: 0 24rpx;
  height: 76rpx;
  border-radius: 999rpx;
  background: rgb(255 255 255 / 8%);
}

.search-input {
  flex: 1;
  font-size: 26rpx;
  color: #fff;
}

.search-clear {
  padding: 8rpx;
  font-size: 26rpx;
  color: #94a3b8;
}

.result-count {
  display: block;
  margin: 16rpx 8rpx 0;
  font-size: 22rpx;
  color: #94a3b8;
}

.categories {
  white-space: nowrap;
  margin-top: 20rpx;
  padding: 0 8rpx;
}

.cat {
  display: inline-block;
  margin-right: 14rpx;
  padding: 10rpx 24rpx;
  border-radius: 999rpx;
  background: rgb(255 255 255 / 8%);
  font-size: 24rpx;
  color: #cbd5e1;
}

.cat.on {
  background: #2f6bff;
  color: #fff;
}

.feed {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
  margin-top: 24rpx;
}

.skeleton-card {
  height: 48vh;
  overflow: hidden;
  border-radius: 28rpx;
  background: rgb(255 255 255 / 4%);
}

.skeleton {
  background: linear-gradient(90deg, #151922 25%, #232a37 50%, #151922 75%);
  background-size: 200% 100%;
  animation: shimmer 1.4s infinite;
}

.skeleton-cover {
  width: 100%;
  height: 70%;
}

.skeleton-body {
  padding: 24rpx;
}

.skeleton-line {
  height: 26rpx;
  margin-top: 16rpx;
  border-radius: 8rpx;
}

.skeleton-line.short {
  width: 50%;
}

@keyframes shimmer {
  from {
    background-position: 200% 0;
  }

  to {
    background-position: -200% 0;
  }
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  margin-top: 140rpx;
}

.empty-title {
  font-size: 28rpx;
  color: #94a3b8;
}

.empty-hint {
  font-size: 22rpx;
  color: #64748b;
}
</style>

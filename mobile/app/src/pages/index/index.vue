<script setup lang="ts">
import { computed, ref } from "vue";
import { onLoad, onPullDownRefresh } from "@dcloudio/uni-app";
import CapabilityCard from "@/components/CapabilityCard.vue";
import TabBar, { type TabName } from "@/components/TabBar.vue";
import { useSessionStore } from "@/store/session";

const store = useSessionStore();
const state = store.state;

const activeCategory = ref("全部");

onLoad(() => {
  if (!state.bootstrapped) void store.bootstrap();
});

onPullDownRefresh(async () => {
  await store.bootstrap();
  uni.stopPullDownRefresh();
});

const categories = computed(() => {
  const seen = new Set(state.capabilities.map((item) => item.category));
  return ["全部", ...seen];
});

const visible = computed(() =>
  activeCategory.value === "全部"
    ? state.capabilities
    : state.capabilities.filter((item) => item.category === activeCategory.value),
);

const enabledCount = computed(() => state.capabilities.filter((item) => item.enabled).length);

// While the first bootstrap is in flight, show placeholders rather than a flash of empty
// content; once it is done, an empty category gets its own explanation.
const isLoading = computed(() => !state.bootstrapped);
const isEmpty = computed(() => state.bootstrapped && visible.value.length === 0);

const todayText = computed(() => `¥${(state.wallet.todayRemainingFen / 100).toFixed(2)}`);

const currentOrg = computed(
  () => state.organizations.find((org) => org.id === state.currentOrgId)?.name ?? "未加入组织",
);

function chooseCategory(category: string) {
  activeCategory.value = category;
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

    <view v-if="state.bootstrapped && state.offline" class="offline-bar">
      离线示例：当前展示公开演示内容，联网后自动恢复真实数据
    </view>

    <view class="stats">
      <view class="stat">
        <text class="stat-value">{{ enabledCount }}</text>
        <text class="stat-label">已开通能力</text>
      </view>
      <view class="stat">
        <text class="stat-value">{{ todayText }}</text>
        <text class="stat-label">今日剩余额度</text>
      </view>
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

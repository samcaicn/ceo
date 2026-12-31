<script setup lang="ts">
import { computed, ref } from "vue";
import { onLoad, onShow } from "@dcloudio/uni-app";
import { useSessionStore } from "@/store/session";
import type { Capability } from "@/types";
import { coverTheme } from "@/components/coverTheme";
import {
  loadFavorites,
  loadRecent,
  saveFavorites,
  saveRecent,
  toggleId,
  touchRecent,
} from "@/store/library";

const store = useSessionStore();
const state = store.state;

const capability = ref<Capability | undefined>(undefined);
// Device-side library: starring and "recently used" are local preferences, usable by guests.
const favorites = ref<string[]>(loadFavorites());
const recent = ref(loadRecent());
const isFavorite = computed(() => favorites.value.includes(capability.value?.id ?? ""));

function remember(entry: { id: string; name: string }) {
  const next = touchRecent(recent.value, entry);
  saveRecent(next);
  recent.value = next;
}

function load(id: string | undefined) {
  capability.value = state.capabilities.find((item) => item.id === id);
  if (capability.value) remember({ id: capability.value.id, name: capability.value.name });
}

function toggleFavorite() {
  const target = capability.value;
  if (!target) return;
  const next = toggleId(favorites.value, target.id);
  saveFavorites(next);
  favorites.value = next;
  uni.showToast({ title: next.includes(target.id) ? "已收藏" : "已取消收藏", icon: "none" });
}

onLoad((options) => {
  const id = (options as { id?: string }).id;
  load(id);
});

// Returning from a chat or after an enable must not show stale state.
onShow(() => {
  if (capability.value) load(capability.value.id);
});

const script = computed(() => capability.value?.mediaJson?.demoScript);
const video = computed(() => capability.value?.mediaJson?.demoVideo);
const demoGif = computed(() => capability.value?.mediaJson?.demoGif);
const cover = computed(() => capability.value?.mediaJson?.cover);
// With no video, the silent demo animation still shows how it works; otherwise the cover.
const still = computed(() => demoGif.value || cover.value);

const theme = computed(() => coverTheme(capability.value?.id ?? "", capability.value?.name ?? ""));
const coverBackground = computed(
  () => `linear-gradient(160deg, ${theme.value.from} 0%, ${theme.value.to} 100%)`,
);
const glyph = computed(() => theme.value.glyph || (capability.value?.name.slice(0, 1) ?? ""));

async function toggle() {
  const target = capability.value;
  if (!target) return;
  await store.toggleCapability(target, !target.enabled);
}

function openChat() {
  const target = capability.value;
  if (!target) return;
  if (!target.enabled) {
    uni.showToast({ title: "开通后即可对话", icon: "none" });
    return;
  }
  uni.navigateTo({
    url: `/pages/chat/index?id=${target.id}&name=${encodeURIComponent(target.name)}`,
  });
}
</script>

<template>
  <view v-if="capability" class="page">
    <view class="media">
      <video v-if="video" :src="video" class="video" :poster="cover" controls />
      <image v-else-if="still" :src="still" class="cover" mode="aspectFill" lazy-load />
      <view v-else class="cover" :style="{ background: coverBackground }">
        <text class="cover-glyph">{{ glyph }}</text>
      </view>
      <view class="media-scrim" />
      <view class="fav" :class="{ on: isFavorite }" @tap.stop="toggleFavorite">
        {{ isFavorite ? "★" : "☆" }}
      </view>
      <view class="hero-meta">
        <view class="title-row">
          <text class="name">{{ capability.name }}</text>
          <text class="category">{{ capability.category }}</text>
        </view>
        <text class="desc">{{ capability.description }}</text>
      </view>
    </view>

    <view v-if="capability.mediaJson?.highlights?.length" class="section">
      <text class="section-title">能做什么</text>
      <view class="chips">
        <text v-for="item in capability.mediaJson.highlights" :key="item" class="chip">{{
          item
        }}</text>
      </view>
    </view>

    <view v-if="capability.mediaJson?.boundary" class="section">
      <text class="section-title">开通前必读 · 暂不支持什么</text>
      <view class="boundary-box">
        <text class="boundary">{{ capability.mediaJson.boundary }}</text>
        <text class="boundary-hint">超出边界的请求不会被执行；这部分请走组织内人工/既有流程。</text>
      </view>
    </view>

    <view v-if="script" class="section">
      <text class="section-title">看看它怎么干活</text>
      <view class="dialog">
        <view class="bubble bubble-user">
          <text>{{ script.question }}</text>
        </view>
        <view class="bubble bubble-ai">
          <text>{{ script.answer }}</text>
        </view>
        <view v-if="script.resultCard" class="result-card">
          <text class="result-title">{{ script.resultCard.title }}</text>
          <text v-if="script.resultCard.detail" class="result-detail">{{
            script.resultCard.detail
          }}</text>
        </view>
      </view>
    </view>

    <view class="spacer" />

    <view class="actions">
      <button v-if="capability.enabled" class="btn primary" @tap="openChat">去对话</button>
      <button v-else class="btn primary" @tap="toggle">开通</button>
      <button v-if="capability.enabled" class="btn ghost" @tap="toggle">关闭</button>
    </view>
  </view>

  <view v-else class="empty">
    <text>没有这个能力，返回大厅看看别的</text>
  </view>
</template>

<style scoped lang="scss">
.page {
  min-height: 100vh;
  padding-bottom: 200rpx;
  background: #0b0d12;
}

.media {
  position: relative;
  width: 100%;
  height: 58vh;
}

.video,
.cover {
  width: 100%;
  height: 100%;
}

.cover {
  display: flex;
  align-items: center;
  justify-content: center;
}

.cover-glyph {
  font-size: 240rpx;
  font-weight: 800;
  color: rgb(255 255 255 / 24%);
}

.fav {
  position: absolute;
  top: calc(24rpx + env(safe-area-inset-top));
  right: 24rpx;
  z-index: 2;
  width: 72rpx;
  height: 72rpx;
  border-radius: 50%;
  background: rgb(11 13 18 / 56%);
  font-size: 44rpx;
  line-height: 72rpx;
  text-align: center;
  color: #cbd5e1;
}

.fav.on {
  color: #fbbf24;
}

.media-scrim {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 70%;
  background: linear-gradient(180deg, transparent 0%, rgb(11 13 18 / 32%) 45%, #0b0d12 100%);
}

.hero-meta {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  padding: 0 32rpx 28rpx;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.name {
  font-size: 48rpx;
  font-weight: 800;
  letter-spacing: 1rpx;
  color: #fff;
}

.category {
  padding: 4rpx 16rpx;
  border-radius: 999rpx;
  background: rgb(255 255 255 / 16%);
  font-size: 20rpx;
  color: #fff;
}

.desc {
  display: block;
  margin-top: 12rpx;
  font-size: 26rpx;
  line-height: 1.55;
  color: rgb(255 255 255 / 80%);
}

.section {
  margin: 20rpx 24rpx 0;
  padding: 28rpx;
  border-radius: 20rpx;
  background: rgb(255 255 255 / 5%);
}

.section-title {
  display: block;
  margin-bottom: 16rpx;
  font-size: 28rpx;
  font-weight: 700;
  color: #fff;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
}

.chip {
  padding: 6rpx 20rpx;
  border-radius: 999rpx;
  background: rgb(96 165 250 / 16%);
  font-size: 24rpx;
  color: #93c5fd;
}

.boundary-box {
  padding: 18rpx;
  border-radius: 12rpx;
  background: rgb(251 191 36 / 10%);
}

.boundary {
  font-size: 26rpx;
  line-height: 1.6;
  color: #fcd34d;
}

.boundary-hint {
  display: block;
  margin-top: 10rpx;
  font-size: 22rpx;
  line-height: 1.5;
  color: #d97706;
}

.dialog {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

.bubble {
  max-width: 88%;
  padding: 18rpx 24rpx;
  border-radius: 16rpx;
  font-size: 26rpx;
  line-height: 1.6;
}

.bubble-user {
  align-self: flex-end;
  background: #2f6bff;
  color: #fff;
}

.bubble-ai {
  align-self: flex-start;
  background: rgb(255 255 255 / 8%);
  color: #e5e7eb;
}

.result-card {
  align-self: flex-start;
  padding: 20rpx 24rpx;
  border: 2rpx solid rgb(74 222 128 / 40%);
  border-radius: 16rpx;
  background: rgb(34 197 94 / 12%);
}

.result-title {
  display: block;
  font-size: 26rpx;
  font-weight: 600;
  color: #86efac;
}

.result-detail {
  display: block;
  margin-top: 6rpx;
  font-size: 22rpx;
  color: #4ade80;
}

.spacer {
  height: 24rpx;
}

.actions {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  gap: 16rpx;
  padding: 16rpx 24rpx calc(16rpx + env(safe-area-inset-bottom));
  border-top: 1rpx solid rgb(255 255 255 / 8%);
  background: rgb(11 13 18 / 88%);
  backdrop-filter: blur(14px);
}

.btn {
  flex: 1;
  height: 80rpx;
  border-radius: 12rpx;
  font-size: 28rpx;
  line-height: 80rpx;
}

.primary {
  background: #2f6bff;
  color: #fff;
}

.ghost {
  background: rgb(255 255 255 / 10%);
  color: #e5e7eb;
}

.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  color: #64748b;
}
</style>

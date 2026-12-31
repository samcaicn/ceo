<script setup lang="ts">
import { computed } from "vue";
import type { Capability } from "@/types";
import { coverTheme } from "./coverTheme";

const props = defineProps<{
  capability: Capability;
}>();

const emit = defineEmits<{
  select: [id: string];
}>();

// Full-bleed cover, media-app style: the art is the card, the text sits on a scrim.
const theme = computed(() => coverTheme(props.capability.id, props.capability.name));
const background = computed(
  () => `linear-gradient(160deg, ${theme.value.from} 0%, ${theme.value.to} 100%)`,
);
const highlights = computed(() => props.capability.mediaJson?.highlights ?? []);

function open() {
  emit("select", props.capability.id);
}
</script>

<template>
  <view class="card" @tap="open">
    <view class="cover" :style="{ background }">
      <view class="orb orb-a" />
      <view class="orb orb-b" />
      <text class="glyph">{{ theme.glyph }}</text>
      <view class="scrim" />
      <view class="badge" :class="capability.enabled ? 'on' : 'off'">
        {{ capability.enabled ? "已开通" : "未开通" }}
      </view>
      <view class="meta">
        <view class="title-row">
          <text class="name">{{ capability.name }}</text>
          <text class="category">{{ capability.category }}</text>
        </view>
        <text class="desc">{{ capability.description }}</text>
        <view v-if="highlights.length" class="chips">
          <text v-for="item in highlights" :key="item" class="chip">{{ item }}</text>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.card {
  height: 58vh;
  overflow: hidden;
  border-radius: 28rpx;
}

.cover {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.orb {
  position: absolute;
  border-radius: 50%;
  pointer-events: none;
}

.orb-a {
  top: -140rpx;
  right: -120rpx;
  width: 440rpx;
  height: 440rpx;
  background: radial-gradient(circle at 35% 35%, rgb(255 255 255 / 30%), transparent 70%);
}

.orb-b {
  bottom: -180rpx;
  left: -160rpx;
  width: 520rpx;
  height: 520rpx;
  background: radial-gradient(circle at 60% 40%, rgb(0 0 0 / 28%), transparent 70%);
}

.glyph {
  position: absolute;
  right: 20rpx;
  bottom: -60rpx;
  font-size: 340rpx;
  font-weight: 800;
  line-height: 1;
  color: rgb(255 255 255 / 16%);
}

.scrim {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 64%;
  background: linear-gradient(180deg, transparent 0%, rgb(0 0 0 / 80%) 100%);
}

.badge {
  position: absolute;
  top: 24rpx;
  left: 24rpx;
  padding: 6rpx 18rpx;
  border-radius: 999rpx;
  font-size: 20rpx;
  color: #fff;
  background: rgb(0 0 0 / 38%);
}

.badge.on {
  background: rgb(22 163 74 / 92%);
}

.meta {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  padding: 28rpx;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.name {
  font-size: 46rpx;
  font-weight: 800;
  letter-spacing: 1rpx;
  color: #fff;
}

.category {
  padding: 4rpx 16rpx;
  border-radius: 999rpx;
  background: rgb(255 255 255 / 18%);
  font-size: 20rpx;
  color: #fff;
}

.desc {
  display: block;
  margin-top: 12rpx;
  font-size: 25rpx;
  line-height: 1.5;
  color: rgb(255 255 255 / 78%);
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 10rpx;
  margin-top: 16rpx;
}

.chip {
  padding: 6rpx 16rpx;
  border-radius: 999rpx;
  background: rgb(255 255 255 / 16%);
  font-size: 20rpx;
  color: #fff;
}
</style>

<script setup lang="ts">
export type TabName = "index" | "chat" | "mine";

defineProps<{
  active: TabName;
}>();

const emit = defineEmits<{
  navigate: [tab: TabName];
}>();

const tabs: { key: TabName; label: string }[] = [
  { key: "index", label: "能力大厅" },
  { key: "chat", label: "对话" },
  { key: "mine", label: "我的" },
];
</script>

<template>
  <view class="bar">
    <view
      v-for="tab in tabs"
      :key="tab.key"
      class="item"
      :class="{ on: active === tab.key }"
      @tap="emit('navigate', tab.key)"
    >
      <text>{{ tab.label }}</text>
    </view>
  </view>
</template>

<style scoped lang="scss">
.bar {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 10;
  display: flex;
  border-top: 1rpx solid rgb(255 255 255 / 8%);
  background: rgb(11 13 18 / 84%);
  backdrop-filter: blur(14px);
  padding-bottom: env(safe-area-inset-bottom);
}

.item {
  flex: 1;
  padding: 20rpx 0;
  text-align: center;
  font-size: 26rpx;
  color: #94a3b8;
}

.item.on {
  color: #60a5fa;
  font-weight: 700;
}
</style>

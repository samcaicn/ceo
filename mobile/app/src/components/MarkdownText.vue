<script setup lang="ts">
import { computed } from "vue";
import { parseInlineMarkdown } from "@/components/markdown";

const props = defineProps<{
  text: string;
}>();

const segments = computed(() => parseInlineMarkdown(props.text));
</script>

<template>
  <text class="markdown">
    <text v-for="(segment, index) in segments" :key="index" :class="segment.kind">{{
      segment.value
    }}</text>
  </text>
</template>

<style scoped lang="scss">
.markdown {
  line-height: 1.6;
}

.bold {
  font-weight: 600;
}

.code {
  padding: 2rpx 8rpx;
  border-radius: 6rpx;
  background: rgb(255 255 255 / 20%);
  font-family: ui-monospace, monospace;
}
</style>

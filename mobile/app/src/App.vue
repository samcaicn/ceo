<script setup lang="ts">
import { onLaunch } from "@dcloudio/uni-app";
import { useSessionStore } from "@/store/session";

onLaunch(() => {
  // Read-only for guests: the catalog and demo material load without a token (§3.1).
  void useSessionStore().bootstrap();
});
</script>

<template>
  <view />
</template>

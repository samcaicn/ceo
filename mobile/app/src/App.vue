<script setup lang="ts">
import { onLaunch } from "@dcloudio/uni-app";
import { useSessionStore } from "@/store/session";
import { runUpdateCheck } from "@/update";

onLaunch(() => {
  // Read-only for guests: the catalog and demo material load without a token (§3.1).
  void useSessionStore().bootstrap();
  // Resource hot-update (§5.4) is silent; with no VITE_UPDATE_MANIFEST configured it is a no-op.
  // The version comes from package.json via the __APP_VERSION__ define — never hardcode it here.
  void runUpdateCheck(__APP_VERSION__);
});
</script>

<template>
  <view />
</template>

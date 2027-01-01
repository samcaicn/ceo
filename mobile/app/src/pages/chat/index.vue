<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { onLoad } from "@dcloudio/uni-app";
import MarkdownText from "@/components/MarkdownText.vue";
import TabBar from "@/components/TabBar.vue";
import { useSessionStore } from "@/store/session";
import * as client from "@/api/client";
import { clearThread, loadThread, saveThread } from "@/store/threads";
import type { ChatMessage } from "@/types";

const store = useSessionStore();
const state = store.state;

const capabilityName = ref("");
const capabilityId = ref("");
const messages = ref<ChatMessage[]>([]);
const draft = ref("");
const sending = ref(false);
let nextId = 1;

/** Persist the thread so leaving and returning does not lose the conversation. */
function persist() {
  if (!capabilityId.value) return;
  saveThread(capabilityId.value, messages.value);
}

function resetThread() {
  messages.value = [];
  nextId = 1;
  if (capabilityId.value) clearThread(capabilityId.value);
  uni.showToast({ title: "本次对话已清空", icon: "none" });
}

onLoad((options) => {
  const name = (options as { name?: string }).name;
  const id = (options as { id?: string }).id;
  capabilityName.value = decodeURIComponent(name ?? "");
  capabilityId.value = id ?? "";
  messages.value = loadThread(capabilityId.value);
  nextId = messages.value.reduce((max, item) => Math.max(max, item.id), 0) + 1;
});

// One concrete question beats an empty input box: the capability's own demo question, sent as
// a tap. Guests are routed to binding instead of a silent failure.
const suggestion = computed(() => {
  const item = state.capabilities.find((entry) => entry.id === capabilityId.value);
  return item?.mediaJson?.demoScript?.question ?? "";
});

function askSuggestion() {
  if (!suggestion.value || sending.value) return;
  if (!state.token) {
    uni.showToast({ title: "先到「我的」绑定身份，再带着这个能力开聊", icon: "none" });
    return;
  }
  draft.value = suggestion.value;
  void send();
}

function scrollToBottom() {
  // A fixed-height scroll-view is enough for the demo; the cloud-backed stream will drive
  // scroll-into-view once it lands.
  void nextTick();
}

async function send() {
  const text = draft.value.trim();
  if (!text || sending.value) return;
  messages.value.push({ id: nextId++, role: "user", text });
  draft.value = "";
  sending.value = true;
  scrollToBottom();
  persist();

  try {
    // The real path is a streaming POST to the session endpoint with the capability context;
    // until that endpoint is wired this says so instead of inventing an answer.
    await client.request<{ reply: string }>("/sessions/messages", {
      method: "POST",
      data: { text, capability_name: capabilityName.value },
    });
  } catch {
    messages.value.push({
      id: nextId++,
      role: "assistant",
      text: capabilityName.value
        ? `「${capabilityName.value}」还没连上云端。绑定身份并开通能力后，这里会流式返回回答。`
        : "还没连上云端。先到「我的」完成绑定，再带着能力语境开聊。",
    });
    scrollToBottom();
    persist();
  } finally {
    sending.value = false;
  }
}

function recordVoice() {
  uni.showToast({ title: "语音输入：录音上传开发中", icon: "none" });
}

function navigate(tab: "index" | "chat" | "mine") {
  if (tab === "chat") return;
  uni.reLaunch({ url: `/pages/${tab}/index` });
}
</script>

<template>
  <view class="page">
    <view v-if="capabilityName" class="capsule">能力语境：{{ capabilityName }}</view>

    <view v-if="suggestion" class="suggestion" @tap="askSuggestion">
      <text class="suggestion-label">试试这样问</text>
      <text class="suggestion-text">{{ suggestion }}</text>
    </view>

    <view v-if="!state.token" class="guest-tip">
      你在以游客身份浏览演示。到「我的」绑定身份后，才能带着能力开聊。
    </view>

    <view v-if="messages.length" class="thread-head">
      <text class="thread-count">本次对话 {{ messages.length }} 条（保存在本机）</text>
      <text class="link" @tap="resetThread">清空</text>
    </view>

    <scroll-view scroll-y class="thread">
      <view v-for="message in messages" :key="message.id" class="row" :class="message.role">
        <view class="bubble" :class="message.role">
          <MarkdownText :text="message.text" />
        </view>
      </view>
      <view v-if="messages.length === 0" class="placeholder">
        <text>{{
          suggestion ? `例如：${suggestion}` : "问点什么试试，例如：帮我看下这个能力能解决什么问题"
        }}</text>
      </view>
    </scroll-view>

    <view class="composer">
      <input
        v-model="draft"
        class="input"
        placeholder="输入消息"
        :disabled="sending"
        @confirm="send"
      />
      <button class="voice" @tap="recordVoice">🎤</button>
      <button class="send" :disabled="sending" @tap="send">发送</button>
    </view>

    <TabBar active="chat" @navigate="navigate" />
  </view>
</template>

<style scoped lang="scss">
.page {
  display: flex;
  flex-direction: column;
  // The tab bar is position: fixed, so reserve its height here or the composer hides behind it.
  height: 100vh;
  padding-bottom: calc(170rpx + env(safe-area-inset-bottom));
  box-sizing: border-box;
  background: #0b0d12;
}

.capsule {
  padding: 12rpx 24rpx;
  background: rgb(96 165 250 / 14%);
  font-size: 22rpx;
  color: #93c5fd;
}

.guest-tip {
  padding: 12rpx 24rpx;
  background: rgb(251 191 36 / 10%);
  font-size: 22rpx;
  color: #fbbf24;
}

.suggestion {
  display: flex;
  align-items: center;
  gap: 12rpx;
  margin: 16rpx 24rpx 0;
  padding: 16rpx 20rpx;
  border-radius: 14rpx;
  background: rgb(96 165 250 / 12%);
}

.suggestion-label {
  flex-shrink: 0;
  padding: 4rpx 12rpx;
  border-radius: 999rpx;
  background: #2f6bff;
  font-size: 20rpx;
  color: #fff;
}

.suggestion-text {
  font-size: 24rpx;
  line-height: 1.4;
  color: #bfdbfe;
}

.thread-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8rpx 24rpx 0;
}

.thread-count {
  font-size: 22rpx;
  color: #64748b;
}

.link {
  font-size: 24rpx;
  color: #93c5fd;
}

.thread {
  flex: 1;
  padding: 24rpx;
}

.row {
  display: flex;
  margin-bottom: 24rpx;
}

.row.user {
  justify-content: flex-end;
}

.bubble {
  max-width: 78%;
  padding: 18rpx 24rpx;
  border-radius: 16rpx;
  font-size: 28rpx;
}

.bubble.user {
  background: #2f6bff;
  color: #fff;
}

.bubble.assistant {
  background: rgb(255 255 255 / 8%);
  color: #e5e7eb;
}

.placeholder {
  margin-top: 120rpx;
  text-align: center;
  font-size: 26rpx;
  color: #64748b;
}

.composer {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 16rpx 24rpx;
  border-top: 1rpx solid rgb(255 255 255 / 8%);
  background: rgb(255 255 255 / 4%);

  text {
    font-size: 28rpx;
  }
}

.input {
  flex: 1;
  height: 72rpx;
  padding: 0 20rpx;
  border-radius: 36rpx;
  background: rgb(255 255 255 / 10%);
  font-size: 28rpx;
  color: #fff;
}

.voice {
  width: 72rpx;
  height: 72rpx;
  padding: 0;
  border-radius: 50%;
  background: rgb(255 255 255 / 10%);
  font-size: 28rpx;
  line-height: 72rpx;
}

.send {
  width: 120rpx;
  height: 72rpx;
  padding: 0;
  border-radius: 36rpx;
  background: #2f6bff;
  color: #fff;
  font-size: 28rpx;
  line-height: 72rpx;
}

.send[disabled] {
  opacity: 0.5;
}
</style>

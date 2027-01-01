<script setup lang="ts">
import { computed, ref } from "vue";
import { useSessionStore } from "@/store/session";
import * as client from "@/api/client";

const store = useSessionStore();
const state = store.state;

const needsLogin = computed(() => !state.token);
const inviteCode = ref("");
const busy = ref(false);
const result = ref<{ kind: "applying" | "joined"; text: string } | null>(null);

const organizations = computed(() => state.organizations);
const currentOrgId = computed(() => state.currentOrgId);

async function join() {
  if (busy.value) return;
  if (!/^\d{8}$/.test(inviteCode.value)) {
    uni.showToast({ title: "输入 8 位数字邀请码", icon: "none" });
    return;
  }
  busy.value = true;
  try {
    const response = await client.joinByCode(inviteCode.value);
    inviteCode.value = "";
    const orgs = response.organizations ?? [];
    const names = orgs.map((org) => org.name).filter(Boolean).join("、");
    const applying = orgs.some(
      (org) => org.status === "applying" || org.status === "pending",
    );
    result.value = {
      kind: applying ? "applying" : "joined",
      text:
        names === ""
          ? "已提交申请"
          : applying
            ? `已申请加入：${names}（审核中）`
            : `已加入：${names}`,
    };
    await store.bootstrap();
  } catch (error) {
    result.value = null;
    uni.showToast({
      title: error instanceof Error ? error.message : "邀请码无效",
      icon: "none",
    });
  } finally {
    busy.value = false;
  }
}

async function switchOrg(id: string) {
  const ok = await store.switchOrganization(id);
  if (!ok) uni.showToast({ title: "切换组织失败", icon: "none" });
}

function goMine() {
  uni.switchTab({ url: "/pages/mine/index" });
}
</script>

<template>
  <view class="page">
    <view class="card">
      <text class="card-title">创建 / 加入企业</text>

      <view v-if="needsLogin" class="gate">
        <text class="hint">先绑定身份，再创建或加入企业。</text>
        <button class="ghost" @tap="goMine">去绑定</button>
      </view>

      <template v-else>
        <text class="label">新建企业</text>
        <text class="hint">
          在「对话」里对 AI 助手说「创建组织」即可开通新企业；App 不重复这套组织机制。
        </text>

        <text class="label join-title">加入企业 · 8 位邀请码</text>
        <view class="row">
          <input
            v-model="inviteCode"
            class="field"
            type="number"
            placeholder="输入 8 位数字码"
            maxlength="8"
          />
          <button class="mini" :disabled="busy" @tap="join">申请加入</button>
        </view>
        <text v-if="result" class="result" :class="result.kind">{{ result.text }}</text>

        <view v-if="organizations.length" class="orgs">
          <view
            v-for="org in organizations"
            :key="org.id"
            class="org-line"
            @tap="switchOrg(org.id)"
          >
            <text>{{ org.name }}<text v-if="org.role">（{{ org.role }}）</text></text>
            <text v-if="org.status === 'applying'" class="tag applying">审核中</text>
            <text v-else-if="org.id === currentOrgId" class="tag current">当前</text>
          </view>
        </view>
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

.join-title {
  margin-top: 28rpx;
}

.hint {
  display: block;
  margin-top: 10rpx;
  font-size: 22rpx;
  line-height: 1.6;
  color: #94a3b8;
}

.gate {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
  align-items: flex-start;
}

.row {
  display: flex;
  gap: 16rpx;
  align-items: center;
  margin-top: 16rpx;
}

.field {
  flex: 1;
  height: 80rpx;
  padding: 0 20rpx;
  border-radius: 12rpx;
  background: rgb(255 255 255 / 8%);
  font-size: 28rpx;
  color: #fff;
}

.mini {
  width: 180rpx;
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

.result {
  display: block;
  margin-top: 16rpx;
  font-size: 24rpx;
  color: #4ade80;
}

.result.applying {
  color: #fbbf24;
}

.orgs {
  margin-top: 20rpx;
}

.org-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18rpx 0;
  border-top: 1rpx solid rgb(255 255 255 / 8%);
  font-size: 26rpx;
  color: #cbd5e1;
}

.tag {
  padding: 4rpx 16rpx;
  border-radius: 999rpx;
  font-size: 22rpx;
}

.tag.current {
  background: rgb(96 165 250 / 16%);
  color: #93c5fd;
}

.tag.applying {
  background: rgb(251 191 36 / 16%);
  color: #fbbf24;
}
</style>

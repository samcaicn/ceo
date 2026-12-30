import { reactive } from "vue";
import * as client from "@/api/client";
import { mockBootstrap } from "@/api/mock";
import type { BootstrapPayload, Capability, Organization, Wallet } from "@/types";

/**
 * The only client-side state in the app. Identity, organization, capability and wallet all
 * originate from the cloud (§4); this store keeps them for rendering and re-reads them after
 * an action. A guest session is a real session: everything is readable, only actions need a
 * token.
 */
export interface SessionState {
  bootstrapped: boolean;
  /** True when the last bootstrap had no reachable cloud and served the public demo catalog. */
  offline: boolean;
  token: string;
  phone: string;
  organizations: Organization[];
  currentOrgId: string;
  capabilities: Capability[];
  wallet: Wallet;
  fingerprintEnabled: boolean;
}

const state = reactive<SessionState>({
  bootstrapped: false,
  offline: false,
  token: "",
  phone: "",
  organizations: [],
  currentOrgId: "",
  capabilities: [],
  wallet: { balanceFen: 0, todayRemainingFen: 0 },
  fingerprintEnabled: false,
});

function apply(payload: BootstrapPayload) {
  state.organizations = payload.organizations;
  state.currentOrgId = payload.currentOrgId;
  state.capabilities = payload.capabilities;
  state.wallet = payload.wallet;
}

function toast(title: string) {
  uni.showToast({ title, icon: "none" });
}

export function useSessionStore() {
  async function bootstrap() {
    try {
      apply(await client.fetchBootstrap());
      state.offline = false;
    } catch {
      // Offline or no reachable cloud yet: guests still get the public catalog (§3.1), with a
      // visible flag so nobody mistakes the demo content for live data.
      apply(mockBootstrap());
      state.offline = true;
    }
    state.bootstrapped = true;
    state.token = client.storage.getToken();
    state.phone = client.storage.getPhone();
    state.fingerprintEnabled = client.storage.isFingerprintEnabled();

    const remembered = client.storage.getOrgId();
    if (remembered && state.organizations.some((org) => org.id === remembered)) {
      state.currentOrgId = remembered;
    }
    const demoEnabled = client.storage.getDemoEnabled();
    if (demoEnabled.length > 0) {
      for (const item of state.capabilities) {
        if (demoEnabled.includes(item.id)) item.enabled = true;
      }
    }
  }

  function switchOrganization(id: string) {
    if (!state.organizations.some((org) => org.id === id)) return;
    state.currentOrgId = id;
    client.storage.setOrgId(id);
    toast("已切换组织");
  }

  /** Optimistic with rollback. Returns whether the action succeeded. */
  async function toggleCapability(capability: Capability, want: boolean): Promise<boolean> {
    if (!state.token) {
      toast("开通前请先到「我的」绑定身份");
      return false;
    }
    const previous = capability.enabled ?? false;
    capability.enabled = want;
    try {
      await client.enableCapability(capability.id, want);
      const enabled = client.storage.getDemoEnabled();
      const next = want
        ? [...new Set([...enabled, capability.id])]
        : enabled.filter((id) => id !== capability.id);
      client.storage.setDemoEnabled(next);
      toast(want ? "已开通" : "已关闭");
      return true;
    } catch (error) {
      capability.enabled = previous;
      toast(error instanceof Error ? error.message : "操作失败");
      return false;
    }
  }

  async function bindWithPhone(phone: string, code: string) {
    const result = await client.bindPhone(phone, code);
    client.storage.setToken(result.token);
    client.storage.setPhone(phone);
    state.token = result.token;
    state.phone = phone;
    toast("绑定成功");
    await bootstrap();
  }

  async function bindWithSso(provider: string) {
    const result = await client.bindSso(provider);
    client.storage.setToken(result.token);
    state.token = result.token;
    toast("登录成功");
    await bootstrap();
  }

  /**
   * Local door only: a successful match unlocks the stored token, the server keeps trusting
   * the token itself (§5.1). Never claims success when the device has no biometric mode.
   */
  function unlockWithBiometrics(): Promise<boolean> {
    return new Promise((resolve) => {
      uni.checkIsSupportSoterAuthentication({
        success: (supported) => {
          const modes = supported.supportMode ?? [];
          if (modes.length === 0) {
            resolve(false);
            return;
          }
          uni.startSoterAuthentication({
            requestAuthModes: modes,
            challenge: "ceobuddy",
            authContent: "验证指纹以解锁",
            success: () => resolve(true),
            fail: () => resolve(false),
          });
        },
        fail: () => resolve(false),
      });
    });
  }

  function signOut() {
    client.storage.clearToken();
    client.storage.setFingerprintEnabled(false);
    state.token = "";
    state.phone = "";
    state.fingerprintEnabled = false;
    toast("已退出，能力大厅仍可浏览");
  }

  return {
    state,
    bootstrap,
    switchOrganization,
    toggleCapability,
    bindWithPhone,
    bindWithSso,
    unlockWithBiometrics,
    signOut,
  };
}

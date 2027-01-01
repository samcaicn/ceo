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
  wallet: { remaining_msgs: 0, limit_msgs: 0, used_msgs: 0 },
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

const BOOTSTRAP_CACHE_KEY = "ceobuddy.bootstrap.cache";

/** Last successful payload, so a flaky network shows the user's own data instead of the demo
 * catalog. Kept outside the state (it is a cache, not truth) and outside user keys. */
function cacheBootstrap(payload: BootstrapPayload): void {
  try {
    uni.setStorageSync(BOOTSTRAP_CACHE_KEY, JSON.stringify({ at: Date.now(), payload }));
  } catch {
    // A full or unavailable storage must never break launch.
  }
}

function readCachedBootstrap(): BootstrapPayload | null {
  try {
    const raw = uni.getStorageSync(BOOTSTRAP_CACHE_KEY);
    if (typeof raw !== "string" || !raw) return null;
    const parsed = JSON.parse(raw) as { payload?: BootstrapPayload };
    return parsed.payload ?? null;
  } catch {
    return null;
  }
}

export function useSessionStore() {
  /** One launch can ask from several places; they share a single flight. */
  let bootstrapping: Promise<void> | null = null;

  function bootstrap(): Promise<void> {
    if (!bootstrapping) {
      bootstrapping = doBootstrap().finally(() => {
        bootstrapping = null;
      });
    }
    return bootstrapping;
  }

  async function doBootstrap() {
    try {
      const payload = await client.fetchBootstrap();
      apply(payload);
      state.offline = false;
      cacheBootstrap(payload);
    } catch {
      // Offline or no reachable cloud yet: prefer the last real payload over the public demo
      // catalog (§3.1), with a visible flag either way.
      const cached = readCachedBootstrap();
      apply(cached ?? mockBootstrap());
      state.offline = true;
    }
    state.bootstrapped = true;
    state.token = client.storage.getToken();
    state.phone = client.storage.getPhone();
    state.fingerprintEnabled = client.storage.isFingerprintEnabled();
    // 组织与能力不做任何本地覆盖：当前组织以 members.current_tenant_id 为准，
    // 能力开通以 tenant_capabilities 为准（唯一事实源在云端）。
  }

  /** 切换当前组织：请求服务端写 members.current_tenant_id，本地不存第二份归属。 */
  async function switchOrganization(id: string): Promise<boolean> {
    if (!state.organizations.some((org) => org.id === id)) return false;
    try {
      const result = await client.switchOrganization(id);
      state.currentOrgId = result.current_org_id;
      state.organizations = result.organizations.map((org) => ({
        id: org.id,
        name: org.name,
        role: org.role ?? "member",
        status: org.status ?? "active",
      }));
      toast("已切换组织");
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "切换失败");
      return false;
    }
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

  /** SSO 一键登录：phone 必填，云端按手机号归一到同一个人；缺号时明确提示，绝不伪造身份。 */
  async function bindWithSso(provider: string, phone?: string) {
    if (!phone) {
      toast("请提供手机号完成绑定");
      return;
    }
    const result = await client.bindSso(provider, phone);
    client.storage.setToken(result.token);
    client.storage.setPhone(phone);
    state.token = result.token;
    state.phone = phone;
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

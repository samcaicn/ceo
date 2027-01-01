/** The user-facing contracts the mobile app consumes. Field names mirror the ceoSaas
 * cloud payloads documented in `../CEOBuddy移动版_设计文档_v1.md`; nothing here invents a
 * second source of truth. */

export interface MediaJson {
  /** Card hero image (CDN/OSS). */
  cover?: string;
  /** Silent auto-playing GIF in the list. Omitted => no player is rendered (anti-black-box rule). */
  demoGif?: string;
  /** Detail-page top video. Omitted => the video slot is not rendered. */
  demoVideo?: string;
  /** Up to four short selling points. */
  highlights?: string[];
  /** Honest boundary note, excerpted from skill_md by the backend. */
  boundary?: string;
  /** Scripted demo conversation: one question, one answer, one result card. */
  demoScript?: DemoScript;
}

export interface DemoScript {
  question: string;
  answer: string;
  resultCard?: {
    title: string;
    detail?: string;
  };
}

export interface Capability {
  id: string;
  name: string;
  category: string;
  description: string;
  mediaJson?: MediaJson;
  /** Whether the current organization has it enabled. */
  enabled?: boolean;
  /** Role required to enable it, when the cloud says one applies. */
  requiredRole?: string;
}

export interface Organization {
  id: string;
  name: string;
  /** The user's role in this organization. */
  role: string;
  /** active | applying — mirrors memberships/join_requests. */
  status: string;
}

export interface Wallet {
  /** 今日剩余可发送条数（billing quotas.free_msgs 口径，唯一事实源在云端）。 */
  remaining_msgs: number;
  limit_msgs: number;
  used_msgs: number;
}

export interface BootstrapPayload {
  organizations: Organization[];
  currentOrgId: string;
  capabilities: Capability[];
  wallet: Wallet;
}

/** One turn in a capability conversation. Local-only until the session endpoint lands. */
export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
}

export type PayChannel = "wxpay" | "alipay";

export interface RechargeResult {
  /** 字段名与服务端契约一致（snake_case）。 */
  order_no: string;
  code_url: string;
}

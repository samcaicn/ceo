/**
 * 邀请码展示与有效期的纯逻辑（H5 与原生同口径，后端契约见 mobile/hotupdate/README.md §4）。
 *
 * 后端 `POST /binding_codes` 只回 `{code}`，**不回过期时间**；TTL 由服务端固定为 7 天。
 * 因此端上只能用本机时钟从「生成时刻」起算剩余有效期——这里保持与原生
 * `ShareActivity.TTL_MS` 一致的常量，避免两端文案互相打架。
 */

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export interface InviteRemaining {
  expired: boolean;
  days: number;
  hours: number;
  minutes: number;
}

/** 剩余时长向下取整到天/时/分；<=0 视为已过期。 */
export function remainingFrom(generatedAt: number, now: number): InviteRemaining {
  const left = Math.max(0, generatedAt + INVITE_TTL_MS - now);
  return {
    expired: left <= 0,
    days: Math.floor(left / DAY_MS),
    hours: Math.floor((left % DAY_MS) / HOUR_MS),
    minutes: Math.floor((left % HOUR_MS) / MINUTE_MS),
  };
}

/** 只含数字邀请码的分享文案：不带任何链接，避免把更新源地址带进聊天。 */
export function shareText(code: string): string {
  return `我的 CEOBuddy 邀请码：${code}（7 天内有效），输入即可加入我的企业。`;
}

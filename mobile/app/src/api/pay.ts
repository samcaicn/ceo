import * as client from "@/api/client";
import { isAppPlatform } from "@/api/platform";
import type { PayChannel } from "@/types";

/**
 * Native checkout, per §5.3: the cloud creates the order (`POST /pay/recharge`) and returns a
 * code_url; the app hands it to the WeChat/Alipay SDK and treats the server callback as the
 * source of truth (polling here is only a fallback). Payment credentials and channel
 * availability stay in the cloud — nothing about a merchant account is baked into the app.
 *
 * The native branch is chosen at runtime (`isAppPlatform`) rather than with `#ifdef`, so the
 * same code path is exercised in unit tests and survives the uni-app platform define either way.
 */
/** What the caller needs to know: whether money actually moved on this device. */
export interface PayResult {
  /** True only when a native payment callback succeeded and the order verified paid. */
  paid: boolean;
  orderNo: string;
  codeUrl?: string;
}

/**
 * H5 / mini-program have no native SDK, so an order is created and handed back as a link.
 * That is NOT a completed payment: `paid` stays false and the page must not claim success.
 */
export async function rechargeAndPay(amountFen: number, channel: PayChannel): Promise<PayResult> {
  // The wire contract is snake_case (`order_no`/`code_url`); this module keeps its own
  // camelCase result for the page layer.
  const { order_no: orderNo, code_url: codeUrl } = await client.recharge(amountFen, channel);

  if (!isAppPlatform()) {
    // H5 / mini-program: no native SDK here. Show the order and put the link on the clipboard
    // when asked; the cloud's callback remains the source of truth for "paid".
    uni.showModal({
      title: "请完成支付",
      content: [
        `订单号 ${orderNo}`,
        `金额 ${(amountFen / 100).toFixed(2)} 元`,
        codeUrl ? `支付链接 ${codeUrl}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      cancelText: "未完成",
      confirmText: codeUrl ? "复制支付链接" : "知道了",
      success: (result) => {
        if (!codeUrl || !result.confirm) return;
        uni.setClipboardData({ data: codeUrl });
        uni.showToast({ title: "支付链接已复制", icon: "none" });
      },
    });
    return { paid: false, orderNo, codeUrl };
  }

  await new Promise<void>((resolve, reject) => {
    uni.requestPayment({
      provider: channel,
      // The server contract names the field per channel; both are passed through so the
      // platform bridge can pick what its SDK reads (wechat: orderInfo, alipay: tradeNO).
      ...(channel === "wxpay" ? { orderInfo: codeUrl } : { tradeNO: codeUrl }),
      success: () => resolve(),
      fail: () => reject(new Error("支付未完成")),
    } as UniNamespace.RequestPaymentOptions);
  });
  await waitForPaid(orderNo);
  return { paid: true, orderNo, codeUrl };
}

/** Poll the order until the cloud marks it paid; the server callback remains the source of truth. */
export async function waitForPaid(orderNo: string, attempts = 30, delayMs = 2000): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    const result = await client.queryOrder(orderNo);
    if (result.paid) return;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error("支付结果确认超时，将以服务端回调为准");
}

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
export async function rechargeAndPay(amountFen: number, channel: PayChannel): Promise<void> {
  const { orderNo, codeUrl } = await client.recharge(amountFen, channel);

  if (!isAppPlatform()) {
    // H5 / mini-program: no native SDK here. Hand the code back so the page can guide the
    // user (the cloud's channel contract decides what "complete" looks like on these
    // surfaces).
    uni.showModal({
      title: "请完成支付",
      content: `订单号 ${orderNo}，金额 ${(amountFen / 100).toFixed(2)} 元`,
      showCancel: false,
    });
    return;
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

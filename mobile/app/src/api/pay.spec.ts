import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as client from "@/api/client";
import { rechargeAndPay, waitForPaid } from "@/api/pay";
import { resetUniStub, uniStub } from "@/test/helpers";

vi.mock("@/api/client", () => ({
  recharge: vi.fn(),
  queryOrder: vi.fn(),
}));

const rechargeMock = vi.mocked(client.recharge);
const queryOrderMock = vi.mocked(client.queryOrder);

function setPlatform(platform: string): void {
  process.env.UNI_PLATFORM = platform;
}

describe("rechargeAndPay", () => {
  beforeEach(() => {
    resetUniStub();
    delete process.env.UNI_PLATFORM;
    rechargeMock.mockReset();
    queryOrderMock.mockReset();
    rechargeMock.mockResolvedValue({ orderNo: "ORDER-1", codeUrl: "https://pay.example/ORDER-1" });
    queryOrderMock.mockResolvedValue({ paid: true });
    // Default: the platform bridge reports a completed payment.
    uniStub().uni.requestPayment.mockImplementation((options) => options.success?.());
  });

  afterEach(() => {
    delete process.env.UNI_PLATFORM;
  });

  it("H5/小程序：不下调原生支付，弹出订单提示", async () => {
    setPlatform("h5");

    await rechargeAndPay(1990, "wxpay");

    const modal = uniStub().uni.showModal.mock.calls[0][0] as { title: string; content: string };
    expect(modal.title).toBe("请完成支付");
    expect(modal.content).toContain("ORDER-1");
    expect(modal.content).toContain("19.90");
    expect(uniStub().uni.requestPayment).not.toHaveBeenCalled();
  });

  it("App：微信走 requestPayment(orderInfo)，随后轮询订单", async () => {
    setPlatform("app-plus");

    await rechargeAndPay(1990, "wxpay");

    const payment = uniStub().uni.requestPayment.mock.calls[0][0] as Record<string, unknown>;
    expect(payment.provider).toBe("wxpay");
    expect(payment.orderInfo).toBe("https://pay.example/ORDER-1");
    expect(queryOrderMock).toHaveBeenCalledWith("ORDER-1");
  });

  it("App：支付宝走 tradeNO", async () => {
    setPlatform("app-plus");

    await rechargeAndPay(1990, "alipay");

    const payment = uniStub().uni.requestPayment.mock.calls[0][0] as Record<string, unknown>;
    expect(payment.provider).toBe("alipay");
    expect(payment.tradeNO).toBe("https://pay.example/ORDER-1");
    expect(payment.orderInfo).toBeUndefined();
  });

  it("原生支付失败时不进入轮询，抛出「支付未完成」", async () => {
    setPlatform("app-plus");
    uniStub().uni.requestPayment.mockImplementation((options) => options.fail?.());

    await expect(rechargeAndPay(1990, "wxpay")).rejects.toThrow("支付未完成");
    expect(queryOrderMock).not.toHaveBeenCalled();
  });
});

describe("waitForPaid", () => {
  beforeEach(() => {
    rechargeMock.mockReset();
    queryOrderMock.mockReset();
    uniStub().uni.requestPayment.mockReset();
  });

  it("未支付时按次数轮询，超时抛出确认超时", async () => {
    queryOrderMock.mockResolvedValue({ paid: false });

    await expect(waitForPaid("ORDER-1", 3, 0)).rejects.toThrow("支付结果确认超时");
    expect(queryOrderMock).toHaveBeenCalledTimes(3);
    expect(queryOrderMock).toHaveBeenNthCalledWith(1, "ORDER-1");
  });

  it("中途支付成功即停止", async () => {
    queryOrderMock.mockResolvedValueOnce({ paid: false }).mockResolvedValueOnce({ paid: true });

    await expect(waitForPaid("ORDER-1", 5, 0)).resolves.toBeUndefined();
    expect(queryOrderMock).toHaveBeenCalledTimes(2);
  });
});

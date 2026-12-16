import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { listOrdersAdmin } from "@/server/orders/admin-queries";
import { createOrder } from "@/server/orders/orders";
import { recordRefund } from "@/server/orders/refunds";
import { transitionOrder } from "@/server/orders/transitions";
import { workQueue } from "@/server/reports/queries";
import { admin, orderInput, saleFixture, unpublishTestProducts } from "./fixtures";

afterAll(unpublishTestProducts);

/** P26 Đợt 2 — hoàn tiền khi huỷ đơn đã thu tiền + lọc "cần hoàn tiền". */
describe("Hoàn tiền đơn đã thu tiền", () => {
  it("chuyển khoản đã nhận tiền rồi huỷ → cần hoàn tiền (lọc + Tổng quan); ghi nhận → REFUNDED, lịch sử, audit; không ghi lần hai", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const order = await createOrder(orderInput(f, 2, { paymentMethod: "BANK_TRANSFER" }), { userId: null });
    await transitionOrder(order.id, "confirmPayment", admin(f));
    const before = (await workQueue()).refundDue;
    await transitionOrder(order.id, "cancel", admin(f), { reason: "Khách huỷ" });

    const cancelled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(cancelled).toMatchObject({ status: "CANCELLED", paymentStatus: "PAID" });
    const due = await listOrdersAdmin({ refund: true, q: order.code });
    expect(due.map((o) => [o.id, o.refundDue])).toEqual([[order.id, true]]);
    expect((await workQueue()).refundDue).toBe(before + 1);

    const staff = { userId: f.userId, role: "WAREHOUSE_MANAGER" as const };
    await expect(recordRefund({ orderId: order.id, amountMmk: 1, note: "x" }, staff)).rejects.toMatchObject({ code: "forbidden" });
    await expect(recordRefund({ orderId: order.id, amountMmk: order.totalMmk + 1, note: "KBZ" }, admin(f))).rejects.toMatchObject({ code: "refund_too_much" });

    await recordRefund({ orderId: order.id, amountMmk: order.totalMmk, note: "KBZPay 778899" }, admin(f));
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "REFUNDED",
      refundedMmk: order.totalMmk,
      refundNote: "KBZPay 778899",
    });
    expect(await prisma.auditLog.findFirst({ where: { entityId: order.id, action: "order.refund" } })).toMatchObject({ userId: f.userId });
    expect(await prisma.orderStatusHistory.findFirst({ where: { orderId: order.id, note: { startsWith: "Đã hoàn tiền" } } })).not.toBeNull();
    expect(await listOrdersAdmin({ refund: true, q: order.code })).toEqual([]);
    expect((await workQueue()).refundDue).toBe(before);
    await expect(recordRefund({ orderId: order.id, amountMmk: 1, note: "lần 2" }, admin(f))).rejects.toMatchObject({ code: "refund_not_due" });
  });

  it("đơn chưa nhận tiền / COD bị huỷ → không cần hoàn tiền", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const unpaid = await createOrder(orderInput(f, 1, { paymentMethod: "BANK_TRANSFER" }), { userId: null });
    await transitionOrder(unpaid.id, "cancel", admin(f));
    const cod = await createOrder(orderInput(f, 1, { phone: "09781230003" }), { userId: null });
    await transitionOrder(cod.id, "confirmCod", admin(f));
    await transitionOrder(cod.id, "cancel", admin(f));
    for (const o of [unpaid, cod]) {
      await expect(recordRefund({ orderId: o.id, amountMmk: 1, note: "x" }, admin(f))).rejects.toMatchObject({ code: "refund_not_due" });
      expect(await listOrdersAdmin({ refund: true, q: o.code })).toEqual([]);
    }
  });
});

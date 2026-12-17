import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createDocument, postDocument } from "@/server/inventory/documents";
import { createOrder } from "@/server/orders/orders";
import { transitionOrder } from "@/server/orders/transitions";
import { readyPreorders, releaseReadyPreorders, stalePreorderWhere } from "@/server/orders/preorder-release";
import { admin, isoDay, makeFixture, orderInput, unpublishTestProducts, type SaleFixture } from "./fixtures";

afterAll(unpublishTestProducts);

// Đề xuất #3 (17/12/2026): chuyển cả loạt đơn đặt trước đủ hàng (thứ tự đặt) + nhắc đơn đã có hàng chờ gọi quá 3 ngày.

async function fixture(): Promise<SaleFixture> {
  const f: SaleFixture = { ...(await makeFixture()), townshipId: "tw-YGN-WYG-KMY" };
  await prisma.product.update({ where: { id: f.productId }, data: { published: true, approvedAt: new Date(), preorderEnabled: true } });
  await prisma.variant.update({ where: { id: f.variantId }, data: { preorderLimit: 20 } });
  return f;
}
async function receive(f: SaleFixture, qty: number, lot: string) {
  const doc = await createDocument({ type: "RECEIVE", toId: f.mm.id, lines: [{ variantId: f.variantId, lotNo: lot, expiryDate: isoDay(400), unitCostVnd: 100_000, qty }] }, f.userId);
  await postDocument(doc.id, f.userId);
}
const opts = () => ({ now: new Date(), blockDays: 0 });

describe("Đề xuất #3: chuyển đơn đặt trước hàng loạt", () => {
  it("chỉ đơn đủ hàng theo thứ tự đặt; đơn đã trả trước sang Chuẩn bị giao; lọc theo phân loại của phiếu nhập", async () => {
    const f = await fixture();
    const other = await fixture();
    const first = await createOrder(orderInput(f, 2, { phone: "09781110001" }), { userId: null });
    const paid = await createOrder({ ...orderInput(f, 1, { phone: "09781110002" }), paymentMethod: "BANK_TRANSFER" }, { userId: null });
    const tooMany = await createOrder(orderInput(f, 5, { phone: "09781110003" }), { userId: null });
    const otherOrder = await createOrder(orderInput(other, 1, { phone: "09781110004" }), { userId: null });
    for (const o of [first, paid, tooMany, otherOrder]) expect(o.status).toBe("AWAITING_STOCK");
    await transitionOrder(paid.id, "confirmPrepayment", admin(f));
    await receive(f, 3, `R${f.tag}`);
    await receive(other, 1, `R${other.tag}`);

    // Phiếu nhập của f: 2 đơn đầu đủ (2 + 1 = 3), đơn 5 cái thiếu; đơn của SP khác không nằm trong phiếu.
    expect((await readyPreorders({ ...opts(), variantIds: [f.variantId] })).map((o) => o.id)).toEqual([first.id, paid.id]);
    const results = await releaseReadyPreorders({ ...opts(), variantIds: [f.variantId] }, admin(f));
    expect(results.map((r) => [r.id, r.ok])).toEqual([[first.id, true], [paid.id, true]]);
    const status = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
    expect(await status(first.id)).toBe("PENDING");
    expect(await status(paid.id)).toBe("PAYMENT_CONFIRMED");
    expect(await status(tooMany.id)).toBe("AWAITING_STOCK");
    expect(await status(otherOrder.id)).toBe("AWAITING_STOCK");
    expect(await prisma.reservation.count({ where: { orderId: { in: [first.id, paid.id] }, status: "ACTIVE" } })).toBe(2);
  });

  it("nhắc đơn đã có hàng (Chờ xác nhận) chưa gọi quá 3 ngày; đơn thường không tính", async () => {
    const f = await fixture();
    const pre = await createOrder(orderInput(f, 1, { phone: "09781110011" }), { userId: null });
    await receive(f, 2, `S${f.tag}`);
    await releaseReadyPreorders({ ...opts(), variantIds: [f.variantId] }, admin(f));
    const normal = await createOrder(orderInput(f, 1, { phone: "09781110012" }), { userId: null });
    expect(normal).toMatchObject({ status: "PENDING", preorder: false });
    const ids = { id: { in: [pre.id, normal.id] } };
    expect(await prisma.order.count({ where: { ...stalePreorderWhere(), ...ids } })).toBe(0);
    const later = new Date(Date.now() + 4 * 86_400_000);
    expect((await prisma.order.findMany({ where: { ...stalePreorderWhere(later), ...ids }, select: { id: true } })).map((o) => o.id)).toEqual([pre.id]);
  });

  it("không có quyền chuyển (Quản lý kho) → forbidden", async () => {
    const f = await fixture();
    await expect(releaseReadyPreorders(opts(), { userId: f.userId, role: "WAREHOUSE_MANAGER" })).rejects.toMatchObject({ code: "forbidden" });
  });
});

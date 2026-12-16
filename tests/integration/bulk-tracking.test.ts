import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { applyBulkTracking, planBulkTracking } from "@/server/orders/bulk-tracking";
import { createOrder } from "@/server/orders/orders";
import { transitionOrder } from "@/server/orders/transitions";
import { admin, orderInput, saleFixture, unpublishTestProducts } from "./fixtures";

afterAll(unpublishTestProducts);

/** P26 Đợt 2 — nhập mã vận đơn hàng loạt. */
describe("Nhập mã vận đơn hàng loạt", () => {
  it("Kiểm tra không đổi gì; Áp dụng: chuẩn bị giao → bàn giao + mã (xuất kho), đang giao → cập nhật mã; lỗi từng dòng", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const ready = await createOrder(orderInput(f, 2), { userId: null });
    await transitionOrder(ready.id, "confirmCod", admin(f));
    const shipping = await createOrder(orderInput(f, 1, { phone: "09781230005" }), { userId: null });
    await transitionOrder(shipping.id, "confirmCod", admin(f));
    await transitionOrder(shipping.id, "ship", admin(f), { carrier: "Royal" });
    const pending = await createOrder(orderInput(f, 1, { phone: "09781230006" }), { userId: null });

    const text = [`${ready.code}\tVTP-111`, `${shipping.code.toLowerCase()}, VTP-222`, `${pending.code} VTP-333`, "OD-KHONG-CO VTP-444", "dong-loi"].join("\n");
    const input = { text, carrier: "VTP" };

    await expect(planBulkTracking(input, { role: "WAREHOUSE_MANAGER" })).rejects.toMatchObject({ code: "forbidden" });
    const plan = await planBulkTracking(input, admin(f));
    expect(plan.rows.map((r) => [r.code, r.action])).toEqual([
      [ready.code, "ship"],
      [shipping.code, "update"],
      [pending.code, "error"],
      ["OD-KHONG-CO", "error"],
    ]);
    expect(plan.errors).toEqual([{ line: 5, raw: "dong-loi", reason: "parse" }]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ready.id } })).status).toBe("COD_CONFIRMED");

    const { results } = await applyBulkTracking(input, admin(f));
    expect(results.map((r) => [r.code, r.ok])).toEqual([
      [ready.code, true],
      [shipping.code, true],
    ]);
    const shipped = await prisma.order.findUniqueOrThrow({ where: { id: ready.id }, include: { deliveries: true, documents: true } });
    expect(shipped.status).toBe("SHIPPING");
    expect(shipped.deliveries).toMatchObject([{ carrier: "VTP", trackingNo: "VTP-111" }]);
    expect(shipped.documents.filter((d) => d.type === "ISSUE")).toHaveLength(1);
    expect(await prisma.delivery.findFirstOrThrow({ where: { orderId: shipping.id } })).toMatchObject({ carrier: "Royal", trackingNo: "VTP-222" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("PENDING");

    // Dán lại cùng danh sách: đơn vừa bàn giao + đơn đã có mã → không đổi, không xuất kho lần hai.
    const again = await planBulkTracking({ text: `${ready.code} VTP-111\n${shipping.code} VTP-222`, carrier: "VTP" }, admin(f));
    expect(again.rows.map((r) => r.action)).toEqual(["unchanged", "unchanged"]);
  });
});

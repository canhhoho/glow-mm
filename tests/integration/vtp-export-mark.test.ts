import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createOrder } from "@/server/orders/orders";
import { transitionOrder } from "@/server/orders/transitions";
import { markVtpExported, vtpOrders } from "@/server/orders/vtp-queries";
import { vtpPreview } from "@/server/orders/vtp-data";
import { admin, orderInput, saleFixture, unpublishTestProducts } from "./fixtures";

afterAll(unpublishTestProducts);

/** P26 Đợt 2 — đánh dấu đơn đã xuất file VTP. */
describe("Đánh dấu đã xuất VTP", () => {
  it("chỉ đơn đang chuẩn bị giao được đánh dấu; danh sách xuất trả mốc đã xuất; ghi audit", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const ready = await createOrder(orderInput(f, 1), { userId: null });
    await transitionOrder(ready.id, "confirmCod", admin(f));
    const pending = await createOrder(orderInput(f, 1, { phone: "09781230004" }), { userId: null });

    const at = new Date("2026-12-17T03:00:00Z");
    expect(await markVtpExported([ready.id, pending.id], f.userId, at)).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ready.id } })).vtpExportedAt).toEqual(at);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: pending.id } })).vtpExportedAt).toBeNull();
    const [row] = await vtpOrders([ready.id]);
    expect(vtpPreview(row).exportedAt).toEqual(at);
    expect(await prisma.auditLog.count({ where: { entityId: ready.id, action: "order.vtp_export" } })).toBe(1);
  });
});

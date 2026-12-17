import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createOrder } from "@/server/orders/orders";
import { transitionOrder } from "@/server/orders/transitions";
import { applyCodStatement, planCodStatement } from "@/server/orders/cod-statement";
import type { CodStatementLine } from "@/server/orders/cod-statement-parse";
import { admin, orderInput, saleFixture, unpublishTestProducts } from "./fixtures";

afterAll(unpublishTestProducts);

const line = (n: number, trackingNo: string, productMmk: number, cashBackMmk = productMmk): CodStatementLine => ({ line: n, trackingNo, productMmk, cashBackMmk, transferDate: "2026-11-16" });

describe("đề xuất #4 — đối soát COD theo bảng đối soát VTP", () => {
  it("ghép theo mã vận đơn, báo lệch/không thấy, hoàn tất đơn đang giao rồi đối soát; chạy lại không ghi trùng", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 30 }]);
    const actor = admin(f);
    const tk = (i: number) => `VTPS${f.tag}${i}`;
    async function codOrder(i: number, steps: ("confirmCod" | "ship" | "complete")[]) {
      const order = await createOrder(orderInput(f, 1), { userId: null });
      for (const step of steps) await transitionOrder(order.id, step, actor, { carrier: "VTP", trackingNo: tk(i) });
      return prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    }
    const done = await codOrder(1, ["confirmCod", "ship", "complete"]);
    const shipping = await codOrder(2, ["confirmCod", "ship"]);
    const wrong = await codOrder(3, ["confirmCod", "ship", "complete"]);
    const lines = [
      line(2, tk(1), done.totalMmk, done.totalMmk - 1500),
      line(3, tk(2), shipping.totalMmk),
      line(4, tk(3), wrong.totalMmk + 1000),
      line(5, tk(9), 50000),
      line(6, tk(8), 0),
    ];

    const plan = await planCodStatement(lines, actor);
    expect(plan.map((r) => r.status)).toEqual(["ready", "complete", "mismatch", "notFound", "noCod"]);
    expect(plan[0]).toMatchObject({ orderId: done.id, feeMmk: 1500 });
    await expect(planCodStatement(lines, { role: "ORDER_STAFF" })).rejects.toMatchObject({ code: "forbidden" });

    // Không bật "hoàn tất luôn" → chỉ đối soát đơn đã hoàn tất.
    const ids = [done.id, shipping.id, wrong.id];
    const first = await applyCodStatement({ lines, reference: `VTP ${f.tag}`, orderIds: ids, complete: false }, actor);
    expect(first).toMatchObject({ remitted: 1, completed: 0, receivedMmk: done.totalMmk - 1500 });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: done.id } })).toMatchObject({ codRemittedMmk: done.totalMmk - 1500, codCarrierFeeMmk: 1500, codRemittanceRef: `VTP ${f.tag}` });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: shipping.id } })).status).toBe("SHIPPING");

    const second = await applyCodStatement({ lines, reference: `VTP ${f.tag}`, orderIds: ids, complete: true }, actor);
    expect(second).toMatchObject({ remitted: 1, completed: 1, receivedMmk: shipping.totalMmk, completeFailures: [] });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: shipping.id } })).toMatchObject({ status: "COMPLETED", paymentStatus: "PAID", codRemittedMmk: shipping.totalMmk, codCarrierFeeMmk: 0 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: wrong.id } })).codRemittedAt).toBeNull();

    expect((await planCodStatement(lines, actor)).map((r) => r.status)).toEqual(["remitted", "remitted", "mismatch", "notFound", "noCod"]);
    await expect(applyCodStatement({ lines, reference: "X", orderIds: ids, complete: true }, actor)).rejects.toThrow(/sẵn sàng/);
    expect(await prisma.auditLog.count({ where: { entityId: { in: [done.id, shipping.id] }, action: "order.cod-remit" } })).toBe(2);
  });
});

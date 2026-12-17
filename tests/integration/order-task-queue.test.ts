import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createOrder } from "@/server/orders/orders";
import { transitionOrder } from "@/server/orders/transitions";
import { listOrdersAdmin } from "@/server/orders/admin-queries";
import { orderTaskWhere } from "@/server/orders/task-queue";
import { admin, orderInput, saleFixture, unpublishTestProducts } from "./fixtures";

afterAll(unpublishTestProducts);

// Đề xuất #5 (17/12/2026): hàng việc đơn theo bước tiếp theo — bộ lọc ?task= trên trạng thái sẵn có.
describe("Hàng việc đơn (?task=)", () => {
  it("call → pick → vtp → tracking theo đúng bước; cũ nhất lên đầu", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    await prisma.product.update({ where: { id: f.productId }, data: { published: true, approvedAt: new Date() } });
    const a = await createOrder(orderInput(f, 1, { phone: "09781230001", name: `Task ${f.tag}` }), { userId: f.userId });
    const b = await createOrder(orderInput(f, 1, { phone: "09781230002", name: `Task ${f.tag}` }), { userId: f.userId });
    const mine = { id: { in: [a.id, b.id] } };
    const inTask = async (task: Parameters<typeof orderTaskWhere>[0]) =>
      (await prisma.order.findMany({ where: { AND: [orderTaskWhere(task), mine] }, orderBy: { createdAt: "asc" }, select: { id: true } })).map((o) => o.id);

    expect(await inTask("call")).toEqual([a.id, b.id]);
    expect((await listOrdersAdmin({ task: "call", q: `Task ${f.tag}` })).map((o) => o.id)).toEqual([a.id, b.id]);
    for (const o of [a, b]) await transitionOrder(o.id, "confirmCod", admin(f));
    expect(await inTask("call")).toEqual([]);
    expect(await inTask("pick")).toEqual([a.id, b.id]);
    expect(await inTask("vtp")).toEqual([a.id, b.id]);

    // Đã chốt phiếu soạn → hết "pick"; đã xuất VTP → hết "vtp".
    await prisma.orderPick.create({ data: { orderId: a.id, printedById: f.userId } });
    await prisma.order.update({ where: { id: a.id }, data: { vtpExportedAt: new Date() } });
    expect(await inTask("pick")).toEqual([b.id]);
    expect(await inTask("vtp")).toEqual([b.id]);

    await prisma.orderPick.delete({ where: { orderId: a.id } });
    await transitionOrder(a.id, "ship", admin(f), { carrier: "VTP" });
    expect(await inTask("tracking")).toEqual([a.id]);
    await prisma.delivery.updateMany({ where: { orderId: a.id }, data: { trackingNo: "VTP123" } });
    expect(await inTask("tracking")).toEqual([]);
  });
});

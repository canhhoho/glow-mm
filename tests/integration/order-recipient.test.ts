import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createOrder } from "@/server/orders/orders";
import { updateOrderRecipient } from "@/server/orders/recipient";
import { transitionOrder } from "@/server/orders/transitions";
import { admin, orderInput, saleFixture, unpublishTestProducts } from "./fixtures";

afterAll(unpublishTestProducts);

/** P26 Đợt 2 — sửa thông tin giao nhận trước khi bàn giao. */
describe("Sửa thông tin giao nhận", () => {
  it("đơn chưa bàn giao: đổi tên / SĐT / thị trấn / địa chỉ → snapshot + mã VTP mới, lịch sử, audit; đã bàn giao → edit_locked", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const order = await createOrder(orderInput(f, 1), { userId: null });
    const other = await prisma.mmTownship.findFirstOrThrow({
      where: { id: { not: f.townshipId }, active: true, district: { active: true, state: { active: true } } },
      include: { district: { include: { state: true } } },
    });
    const input = { orderId: order.id, name: "Daw Mya", phone: "09 4500 1122", phone2: "", townshipId: other.id, addressLine: "No. 5, Pyay Rd", note: "Gọi trước khi giao" };

    // Quyền: kho không có quyền tạo/sửa đơn.
    await expect(updateOrderRecipient(input, { userId: f.userId, role: "WAREHOUSE_MANAGER" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(updateOrderRecipient({ ...input, phone: "123" }, admin(f))).rejects.toMatchObject({ code: "invalid_phone" });
    await expect(updateOrderRecipient({ ...input, townshipId: "tw-khong-co" }, admin(f))).rejects.toMatchObject({ code: "invalid_zone" });

    await updateOrderRecipient(input, admin(f));
    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { address: true } });
    expect(saved).toMatchObject({
      recipientName: "Daw Mya",
      recipientPhone: "0945001122",
      recipientPhone2: null,
      addressText: "No. 5, Pyay Rd",
      townshipId: other.id,
      stateCode: other.district.state.code,
      districtCode: other.district.code,
      townshipCode: other.code,
      note: "Gọi trước khi giao",
      customerId: order.customerId,
    });
    expect(saved.zoneName).toContain(other.nameEn);
    expect(saved.address).toMatchObject({ customerId: order.customerId, townshipId: other.id, line: "No. 5, Pyay Rd" });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: order.id, action: "order.recipient" } });
    expect(log.data).toMatchObject({ before: { recipientName: "Ma Hla" }, after: { recipientName: "Daw Mya" } });
    expect(await prisma.orderStatusHistory.count({ where: { orderId: order.id, note: "Sửa thông tin giao nhận" } })).toBe(1);

    // Gửi lại y hệt → không ghi thêm lịch sử.
    await updateOrderRecipient(input, admin(f));
    expect(await prisma.orderStatusHistory.count({ where: { orderId: order.id, note: "Sửa thông tin giao nhận" } })).toBe(1);

    await transitionOrder(order.id, "confirmCod", admin(f));
    await updateOrderRecipient({ ...input, name: "Daw Mya Mya" }, admin(f));
    await transitionOrder(order.id, "ship", admin(f), { carrier: "VTP" });
    await expect(updateOrderRecipient({ ...input, name: "Sau bàn giao" }, admin(f))).rejects.toMatchObject({ code: "edit_locked" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).recipientName).toBe("Daw Mya Mya");
  });
});

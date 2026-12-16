import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { normalizeMmPhone } from "@/lib/phone";
import { rawId } from "@/lib/schemas";
import { can, type Role } from "@/server/auth/roles";
import { findActiveTownship, townshipLabel, vtpCodes } from "@/server/locations/locations";
import { OrderError } from "./errors";
import { createOrderSchema } from "./orders";
import type { OrderStatus } from "./state-machine";

/**
 * P26 Đợt 2 — sửa thông tin giao nhận (tên, SĐT, SĐT phụ, thị trấn, địa chỉ, ghi chú) khi đơn CHƯA bàn giao vận chuyển.
 * Dùng chung ô kiểm của tạo đơn (`createOrderSchema`, `normalizeMmPhone`, `findActiveTownship`) → snapshot trên đơn đổi
 * giống như lúc đặt. Khách (`customerId`) giữ nguyên; địa chỉ gắn lại vào sổ địa chỉ của khách đó. Ghi lịch sử + audit
 * (trước / sau). Đơn đã giao / huỷ / trả → chặn (`edit_locked`).
 */
export const RECIPIENT_EDITABLE: readonly OrderStatus[] = ["AWAITING_STOCK", "PENDING", "PAYMENT_CONFIRMED", "COD_CONFIRMED", "PACKING"];

const schema = createOrderSchema
  .pick({ name: true, phone: true, phone2: true, townshipId: true, addressLine: true, note: true })
  .extend({ orderId: rawId });

export async function updateOrderRecipient(raw: unknown, actor: { userId: string; role: Role }) {
  if (!can(actor.role, "orders:create")) throw new OrderError("forbidden", "Không có quyền sửa thông tin giao nhận");
  const input = schema.parse(raw);
  const phone = normalizeMmPhone(input.phone);
  if (!phone) throw new OrderError("invalid_phone", "Số điện thoại không hợp lệ");
  const phone2 = input.phone2 ? normalizeMmPhone(input.phone2) : null;
  if (input.phone2 && !phone2) throw new OrderError("invalid_phone", "Số điện thoại phụ không hợp lệ", { field: "phone2" });

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${input.orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: input.orderId } });
    if (!order) throw new OrderError("not_found", "Không tìm thấy đơn");
    if (!RECIPIENT_EDITABLE.includes(order.status)) throw new OrderError("edit_locked", "Đơn đã bàn giao vận chuyển / đã đóng — không sửa thông tin giao nhận");
    const township = await findActiveTownship(input.townshipId, tx);
    if (!township) throw new OrderError("invalid_zone", "Địa chỉ giao hàng không hợp lệ");

    const address =
      (await tx.address.findFirst({ where: { customerId: order.customerId, townshipId: township.id, line: input.addressLine } })) ??
      (await tx.address.create({ data: { customerId: order.customerId, townshipId: township.id, line: input.addressLine } }));
    const next = {
      recipientName: input.name,
      recipientPhone: phone,
      recipientPhone2: phone2 && phone2 !== phone ? phone2 : null,
      addressText: input.addressLine,
      zoneName: townshipLabel(township),
      townshipId: township.id,
      ...vtpCodes(township),
      note: input.note || null,
    };
    const keys = Object.keys(next) as (keyof typeof next)[];
    const changed = keys.filter((k) => (order[k] ?? null) !== (next[k] ?? null));
    if (changed.length === 0) return order;

    const updated = await tx.order.update({ where: { id: order.id }, data: { ...next, addressId: address.id } });
    await tx.orderStatusHistory.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: order.status, userId: actor.userId, note: "Sửa thông tin giao nhận" },
    });
    await tx.auditLog.create({
      data: {
        userId: actor.userId,
        action: "order.recipient",
        entity: "Order",
        entityId: order.id,
        data: { code: order.code, before: Object.fromEntries(changed.map((k) => [k, order[k]])), after: Object.fromEntries(changed.map((k) => [k, next[k]])) },
      },
    });
    return updated;
  });
}

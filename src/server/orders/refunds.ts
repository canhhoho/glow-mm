import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { mmTextReq, rawId } from "@/lib/schemas";
import { can, type Role } from "@/server/auth/roles";
import type { Prisma } from "@/generated/prisma/client";
import { OrderError } from "./errors";

/**
 * P26 Đợt 2 — hoàn tiền cho khách. Đơn CHUYỂN KHOẢN đã nhận tiền (`paymentStatus = PAID`) rồi bị huỷ hoặc trả hết hàng
 * (RETURNED) mà chưa đánh dấu hoàn tiền → "cần hoàn tiền". Nhân viên chuyển trả ngoài hệ thống rồi ghi nhận ở trang đơn:
 * `paymentStatus = REFUNDED` + số tiền / ghi chú / thời điểm. Đơn COD đi đường đối soát COD (ngoại lệ), không ở đây.
 */
export const REFUND_DUE_WHERE = {
  paymentMethod: "BANK_TRANSFER",
  paymentStatus: "PAID",
  status: { in: ["CANCELLED", "RETURNED"] },
} satisfies Prisma.OrderWhereInput;

export function needsRefund(o: { paymentMethod: string; paymentStatus: string; status: string }): boolean {
  return o.paymentMethod === "BANK_TRANSFER" && o.paymentStatus === "PAID" && (o.status === "CANCELLED" || o.status === "RETURNED");
}

const schema = z.object({
  orderId: rawId,
  amountMmk: z.coerce.number().int().positive().max(2_147_483_647),
  note: mmTextReq(500),
});

export async function recordRefund(raw: unknown, actor: { userId: string; role: Role }, now = new Date()) {
  if (!can(actor.role, "orders:confirm-payment")) throw new OrderError("forbidden", "Không có quyền ghi nhận hoàn tiền");
  const input = schema.parse(raw);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${input.orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: input.orderId } });
    if (!order) throw new OrderError("not_found", "Không tìm thấy đơn");
    if (!needsRefund(order)) throw new OrderError("refund_not_due", "Đơn không ở trạng thái cần hoàn tiền (chỉ đơn chuyển khoản đã nhận tiền rồi huỷ / trả hết hàng)");
    if (input.amountMmk > order.totalMmk) throw new OrderError("refund_too_much", "Số tiền hoàn không được lớn hơn tổng đơn");
    const updated = await tx.order.update({
      where: { id: order.id },
      data: { paymentStatus: "REFUNDED", refundedAt: now, refundedMmk: input.amountMmk, refundNote: input.note },
    });
    await tx.orderStatusHistory.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: order.status, userId: actor.userId, note: `Đã hoàn tiền ${input.amountMmk} MMK — ${input.note}`, createdAt: now },
    });
    await tx.auditLog.create({
      data: { userId: actor.userId, action: "order.refund", entity: "Order", entityId: order.id, data: { code: order.code, amountMmk: input.amountMmk, note: input.note } },
    });
    return updated;
  });
}

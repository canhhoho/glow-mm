import "server-only";
import { prisma } from "@/lib/db";
import { PREPARING_STATUSES } from "./state-machine";

/**
 * Only orders ready to hand over; exporting does not change stock or order status.
 * P26 Đợt 2: đơn đã xuất vẫn hiện (có `vtpExportedAt`) nhưng trang xuất chỉ chọn sẵn đơn chưa xuất.
 */
export async function vtpOrders(ids?: string[]) {
  return prisma.order.findMany({
    where: { status: { in: [...PREPARING_STATUSES] }, ...(ids ? { id: { in: ids } } : {}) },
    include: { items: { include: { variant: { select: { weightGrams: true } } } } },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
}

/** P26 Đợt 2: ghi mốc đã xuất file VTP (+ audit) cho các đơn vừa xuất. Chỉ đơn còn ở bước chuẩn bị giao. */
export async function markVtpExported(ids: string[], userId: string, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({ where: { id: { in: ids }, status: { in: [...PREPARING_STATUSES] } }, data: { vtpExportedAt: now } });
    await tx.auditLog.createMany({ data: ids.map((id) => ({ userId, action: "order.vtp_export", entity: "Order", entityId: id, data: { at: now.toISOString() } })) });
    return count;
  });
}

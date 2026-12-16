import "server-only";
import { randomUUID } from "node:crypto";
import { rawId } from "@/lib/schemas";
import { prisma } from "@/lib/db";
import { CUSTOMER_ROLE } from "@/server/auth/customer-policy";

/**
 * Khách (tài khoản SĐT) quên mật khẩu — P26 Q1 (16/12/2026, chủ shop duyệt): BỎ tự đổi mật khẩu trên web
 * (ai biết SĐT cũng đổi được mật khẩu người khác). Khách nhắn cửa hàng; admin xác minh rồi đặt mật khẩu tạm ở
 * Tài khoản › Khách hàng › sửa khách (`resetCustomerPassword` trong ./admin.ts).
 *
 * File này chỉ còn xử lý bản ghi CŨ: bản APPROVED + decidedById = null ("khách vừa tự đổi", trước P26) hiện ở
 * /admin/customer-accounts trong 7 ngày để admin bấm "Đã kiểm tra" / khoá tài khoản; bản PENDING kiểu cũ (trước D3)
 * vẫn được admin xác nhận/từ chối và cron dọn khi quá hạn.
 */

export type PasswordResetErrorCode = "not_found" | "not_pending" | "expired" | "not_customer";

export class PasswordResetError extends Error {
  constructor(
    public readonly code: PasswordResetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PasswordResetError";
  }
}

export const RESET_TTL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const pendingWhere = (now: Date) => ({
  OR: [
    { status: "PENDING" as const, expiresAt: { gt: now } },
    { status: "APPROVED" as const, decidedById: null, createdAt: { gte: new Date(now.getTime() - RESET_TTL_DAYS * DAY_MS) } },
  ],
});

/** Số yêu cầu đang chờ / vừa đổi tự động chưa xem (badge menu admin). */
export function pendingPasswordResetCount(now = new Date()) {
  return prisma.passwordResetRequest.count({ where: pendingWhere(now) });
}

/** Yêu cầu đang chờ hoặc vừa đổi tự động cho trang admin (mới nhất trước). */
export async function listPasswordResetRequests(now = new Date()) {
  const rows = await prisma.passwordResetRequest.findMany({
    where: pendingWhere(now),
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      phone: true,
      createdAt: true,
      expiresAt: true,
      user: { select: { id: true, name: true, active: true, createdAt: true, _count: { select: { orders: true } } } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    phone: r.phone,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    userId: r.user.id,
    name: r.user.name,
    active: r.user.active,
    accountCreatedAt: r.user.createdAt,
    orders: r.user._count.orders,
  }));
}

/**
 * Admin xác nhận đã kiểm tra / xử lý yêu cầu đổi mật khẩu.
 */
export async function decidePasswordReset(idRaw: unknown, approve: boolean, actorId: string, now = new Date()) {
  const id = rawId.parse(idRaw);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "PasswordResetRequest" WHERE "id" = ${id} FOR UPDATE`;
    const req = await tx.passwordResetRequest.findUnique({
      where: { id },
      select: { id: true, userId: true, status: true, expiresAt: true, passwordHash: true, user: { select: { role: true } } },
    });
    if (!req) throw new PasswordResetError("not_found", "Không tìm thấy yêu cầu");
    if (req.status !== "PENDING" && req.status !== "APPROVED") throw new PasswordResetError("not_pending", "Yêu cầu đã được xử lý");

    // Xử lý bản ghi cũ (PENDING) nếu có
    if (req.status === "PENDING" && approve && req.passwordHash) {
      if (req.user.role !== CUSTOMER_ROLE) throw new PasswordResetError("not_customer", "Không phải tài khoản khách");
      const updated = await tx.account.updateMany({ where: { userId: req.userId, providerId: "credential" }, data: { password: req.passwordHash } });
      if (updated.count === 0) {
        await tx.account.create({ data: { id: randomUUID(), accountId: req.userId, providerId: "credential", userId: req.userId, password: req.passwordHash } });
      }
      await tx.session.deleteMany({ where: { userId: req.userId } });
    }

    await tx.passwordResetRequest.update({
      where: { id },
      data: { status: approve ? "APPROVED" : "REJECTED", passwordHash: null, decidedAt: now, decidedById: actorId },
    });
    await tx.auditLog.create({
      data: { userId: actorId, action: approve ? "customer.passwordReset.approve" : "customer.passwordReset.reject", entity: "User", entityId: req.userId },
    });
  });
}

/** Dọn yêu cầu quá hạn (cron `cleanup`): chuyển REJECTED, decidedById null = hệ thống, xoá hash. */
export async function expirePasswordResets(now = new Date()) {
  const r = await prisma.passwordResetRequest.updateMany({
    where: { status: "PENDING", expiresAt: { lte: now } },
    data: { status: "REJECTED", passwordHash: null, decidedAt: now },
  });
  return r.count;
}

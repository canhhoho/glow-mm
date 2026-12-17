import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/server/auth/roles";
import { OrderError } from "./errors";
import { preorderQueue } from "./preorder";
import { TRANSITIONS } from "./state-machine";
import { transitionOrder, type Actor } from "./transitions";
import type { AvailabilityOpts } from "./availability";

/** Đề xuất #3 (17/12/2026): đơn đặt trước đã "hàng về" (Chờ xác nhận, giữ hàng không hạn) mà chưa gọi xác nhận sau số ngày này → nhắc. */
export const PREORDER_STALE_DAYS = 3;

export function stalePreorderWhere(now = new Date()): Prisma.OrderWhereInput {
  return {
    preorder: true,
    status: "PENDING",
    history: { some: { toStatus: "PENDING", createdAt: { lte: new Date(now.getTime() - PREORDER_STALE_DAYS * 86_400_000) } } },
  };
}

export type ReleaseResult = { id: string; code: string; ok: true } | { id: string; code: string; ok: false; error: unknown };

/**
 * Đề xuất #3: "Chuyển các đơn đặt trước đã đủ hàng sang xử lý" (một nút, trên phiếu nhập vừa ghi sổ hoặc trang Đơn đặt trước).
 * Theo đúng thứ tự đặt của `preorderQueue` (mô phỏng chia tồn FIFO); `variantIds` có thì chỉ đơn có dòng thuộc các phân loại đó
 * (phiếu nhập). Mỗi đơn đi qua `transitionOrder` trong transaction riêng (state machine, khoá, kiểm tồn lại, giữ hàng):
 * đơn đã trả trước → `stockArrivedPaid` (Chuẩn bị giao), còn lại → `stockArrived` (Chờ xác nhận). Đơn lỗi không kéo đơn khác.
 */
export async function releaseReadyPreorders(opts: AvailabilityOpts & { variantIds?: string[] }, actor: Extract<Actor, { userId: string }>): Promise<ReleaseResult[]> {
  if (!can(actor.role, TRANSITIONS.stockArrived.permission)) throw new OrderError("forbidden", "Không có quyền thực hiện thao tác này");
  const ready = await readyPreorders(opts);
  const results: ReleaseResult[] = [];
  for (const o of ready) {
    try {
      await transitionOrder(o.id, o.paymentStatus === "PAID" ? "stockArrivedPaid" : "stockArrived", actor);
      results.push({ id: o.id, code: o.code, ok: true });
    } catch (error) {
      results.push({ id: o.id, code: o.code, ok: false, error });
    }
  }
  return results;
}

/** Đơn đặt trước đủ hàng theo thứ tự đặt (lọc theo phân loại của phiếu nhập nếu có) — dùng cho nút và để chuyển. */
export async function readyPreorders(opts: AvailabilityOpts & { variantIds?: string[] }) {
  const only = opts.variantIds ? new Set(opts.variantIds) : null;
  return (await preorderQueue(prisma, opts)).filter((o) => o.enough && (!only || o.items.some((i) => only.has(i.variantId))));
}

import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { can, type Role } from "@/server/auth/roles";
import { OrderError } from "./errors";
import { PREPARING_STATUSES, type OrderStatus } from "./state-machine";
import { parseTrackingPaste, TRACKING_PASTE_MAX, type TrackingPasteError } from "./tracking-paste";
import { transitionOrder } from "./transitions";
import { updateTracking } from "./tracking";

/**
 * P26 Đợt 2 — nhập mã vận đơn hàng loạt (dán "mã đơn, mã vận đơn"). Mỗi dòng:
 *  - đơn đang chuẩn bị giao → `ship` qua `transitionOrder` (xuất kho FEFO + tạo lần bàn giao kèm mã) — như nút bàn giao;
 *  - đơn đang giao → sửa mã của lần bàn giao gần nhất qua `updateTracking` (giữ đơn vị vận chuyển cũ);
 *  - trạng thái khác / không thấy đơn → lỗi dòng, không làm gì.
 * `planBulkTracking` chỉ đọc (bước Kiểm tra); `applyBulkTracking` lập lại kế hoạch rồi xử lý TUẦN TỰ, mỗi đơn một
 * transaction riêng (như thao tác hàng loạt `bulk.ts`) → một đơn lỗi không kéo đơn khác.
 */
export const bulkTrackingSchema = z.object({
  text: z.string().max(20_000),
  carrier: z.string().trim().min(1).max(80),
});

export type TrackingPlanRow =
  | { line: number; code: string; trackingNo: string; orderId: string; action: "ship" }
  | { line: number; code: string; trackingNo: string; orderId: string; action: "update"; deliveryId: string; carrier: string; current: string | null }
  | { line: number; code: string; trackingNo: string; orderId: string; action: "unchanged" }
  | { line: number; code: string; trackingNo: string; action: "error"; reason: "not_found" | "status"; status?: OrderStatus };

export type TrackingPlan = { rows: TrackingPlanRow[]; errors: TrackingPasteError[]; tooMany: boolean };

function assertCan(role: Role) {
  if (!can(role, "orders:ship")) throw new OrderError("forbidden", "Không có quyền nhập mã vận đơn");
}

export async function planBulkTracking(raw: unknown, actor: { role: Role }): Promise<TrackingPlan> {
  assertCan(actor.role);
  const input = bulkTrackingSchema.parse(raw);
  const { lines, errors } = parseTrackingPaste(input.text);
  if (lines.length > TRACKING_PASTE_MAX) return { rows: [], errors, tooMany: true };
  const orders = await prisma.order.findMany({
    where: { code: { in: lines.map((l) => l.code) } },
    select: { id: true, code: true, status: true, deliveries: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, carrier: true, trackingNo: true } } },
  });
  const byCode = new Map(orders.map((o) => [o.code, o]));
  const rows = lines.map((l): TrackingPlanRow => {
    const o = byCode.get(l.code);
    if (!o) return { ...l, action: "error", reason: "not_found" };
    if (PREPARING_STATUSES.some((s) => s === o.status)) return { ...l, orderId: o.id, action: "ship" };
    const d = o.deliveries[0];
    if (o.status === "SHIPPING" && d) {
      return d.trackingNo === l.trackingNo
        ? { ...l, orderId: o.id, action: "unchanged" }
        : { ...l, orderId: o.id, action: "update", deliveryId: d.id, carrier: d.carrier, current: d.trackingNo };
    }
    return { ...l, action: "error", reason: "status", status: o.status };
  });
  return { rows, errors, tooMany: false };
}

/** Kết quả trả về trang Nhập mã vận đơn (Server Action). */
export type TrackingState =
  | {
      error?: string;
      mode?: "preview" | "apply";
      rows?: TrackingPlanRow[];
      parseErrors?: TrackingPasteError[];
      tooMany?: boolean;
      results?: { line: number; code: string; ok: boolean; action?: "ship" | "update"; message?: string }[];
    }
  | undefined;

export type TrackingApplyResult = { line: number; code: string; ok: true; action: "ship" | "update" } | { line: number; code: string; ok: false; error: unknown };

export async function applyBulkTracking(raw: unknown, actor: { userId: string; role: Role }): Promise<{ plan: TrackingPlan; results: TrackingApplyResult[] }> {
  const input = bulkTrackingSchema.parse(raw);
  const plan = await planBulkTracking(input, actor);
  const results: TrackingApplyResult[] = [];
  for (const row of plan.rows) {
    if (row.action !== "ship" && row.action !== "update") continue;
    try {
      if (row.action === "ship") await transitionOrder(row.orderId, "ship", actor, { carrier: input.carrier, trackingNo: row.trackingNo });
      else await updateTracking({ orderId: row.orderId, deliveryId: row.deliveryId, carrier: row.carrier, trackingNo: row.trackingNo }, actor);
      results.push({ line: row.line, code: row.code, ok: true, action: row.action });
    } catch (error) {
      results.push({ line: row.line, code: row.code, ok: false, error });
    }
  }
  return { plan, results };
}

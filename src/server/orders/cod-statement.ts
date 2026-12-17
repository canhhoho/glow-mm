import "server-only";
import { z } from "zod";
import { readSheet } from "read-excel-file/node";
import { prisma } from "@/lib/db";
import { parseCsv } from "@/lib/csv";
import { can, type Role } from "@/server/auth/roles";
import { isRegularCod } from "./cod-aging";
import { remitCodBulk } from "./cod";
import { OrderError } from "./errors";
import { transitionOrder } from "./transitions";
import type { OrderStatus } from "./state-machine";
import { COD_STATEMENT_MAX, type CodStatementLine } from "./cod-statement-parse";

/**
 * Đề xuất #4 — đối soát COD theo bảng đối soát VTP: ghép dòng file với đơn theo mã vận đơn, xem trước, rồi
 *  - đơn còn "Đang giao" (VTP đã giao + thu tiền) → `complete` qua state machine (mỗi đơn một transaction, như nút Giao thành công);
 *  - mọi đơn chọn → `remitCodBulk` một transaction chung mã bảng (tiền về = Cash back, phí = Product Amt − Cash back).
 * Kế hoạch luôn lập lại từ DB khi áp dụng; file chỉ cung cấp số liệu của hãng.
 */

export const MAX_COD_STATEMENT_BYTES = 2 * 1024 * 1024;

export type CodStatementStatus = "ready" | "complete" | "noCod" | "notFound" | "ambiguous" | "remitted" | "notCod" | "mismatch" | "exception" | "status";

export type CodStatementRow = CodStatementLine & {
  status: CodStatementStatus;
  feeMmk: number;
  orderId?: string;
  code?: string;
  totalMmk?: number;
  orderStatus?: OrderStatus;
};

/** Trạng thái chọn được để đối soát (complete = hoàn tất rồi đối soát). */
export const COD_STATEMENT_ACTIONABLE: CodStatementStatus[] = ["ready", "complete"];

export async function readCodStatementFile(file: FormDataEntryValue | null): Promise<unknown[][]> {
  if (!(file instanceof File) || file.size === 0) throw new Error("Chưa chọn file đối soát VTP (.xlsx hoặc .csv).");
  if (file.size > MAX_COD_STATEMENT_BYTES) throw new Error("File quá lớn (tối đa 2 MB).");
  const extension = file.name.toLowerCase().split(".").pop();
  if (extension === "csv") return parseCsv(await file.text());
  if (extension !== "xlsx") throw new Error("Chỉ nhận Excel .xlsx hoặc CSV. Với file .xls cũ, hãy lưu lại thành .xlsx.");
  try {
    return await readSheet(Buffer.from(await file.arrayBuffer()));
  } catch {
    throw new Error("Không đọc được file Excel. Hãy mở file VTP và lưu lại ở định dạng .xlsx.");
  }
}

function assertCan(role: Role) {
  if (!can(role, "orders:reconcile-cod")) throw new OrderError("forbidden", "Không có quyền đối soát COD");
}

export async function planCodStatement(lines: CodStatementLine[], actor: { role: Role }): Promise<CodStatementRow[]> {
  assertCan(actor.role);
  const deliveries = lines.length === 0 ? [] : await prisma.delivery.findMany({
    where: { trackingNo: { in: lines.map((l) => l.trackingNo) } },
    select: {
      trackingNo: true,
      order: { select: { id: true, code: true, status: true, paymentMethod: true, paymentStatus: true, totalMmk: true, codCollectedAt: true, codRemittedAt: true, items: { select: { returnedQty: true } } } },
    },
  });
  const byTracking = new Map<string, (typeof deliveries)[number]["order"][]>();
  for (const d of deliveries) {
    const list = byTracking.get(d.trackingNo!) ?? [];
    if (!list.some((o) => o.id === d.order.id)) list.push(d.order);
    byTracking.set(d.trackingNo!, list);
  }
  return lines.map((l): CodStatementRow => {
    const feeMmk = l.productMmk - l.cashBackMmk;
    const found = byTracking.get(l.trackingNo) ?? [];
    if (found.length === 0) return { ...l, feeMmk, status: l.productMmk === 0 ? "noCod" : "notFound" };
    if (found.length > 1) return { ...l, feeMmk, status: "ambiguous" };
    const o = found[0];
    const base = { ...l, feeMmk, orderId: o.id, code: o.code, totalMmk: o.totalMmk, orderStatus: o.status as OrderStatus };
    if (o.codRemittedAt) return { ...base, status: "remitted" };
    // Đơn không thu hộ (chuyển khoản / COD đã trả trước): VTP chỉ thu phí ship → bỏ qua; có tiền hàng là lệch.
    const prepaid = o.paymentMethod !== "COD" || (o.paymentStatus === "PAID" && !o.codCollectedAt);
    if (prepaid) return { ...base, status: l.productMmk === 0 ? "noCod" : "notCod" };
    if (l.productMmk !== o.totalMmk) return { ...base, status: "mismatch" };
    if (o.status === "SHIPPING") return { ...base, status: o.items.some((i) => i.returnedQty > 0) ? "exception" : "complete" };
    if (o.status === "COMPLETED") return { ...base, status: o.codCollectedAt && isRegularCod(o) ? "ready" : "exception" };
    if (o.status === "RETURNED") return { ...base, status: "exception" };
    return { ...base, status: "status" };
  });
}

export const codStatementLinesSchema = z.array(z.object({
  line: z.number().int().positive(),
  trackingNo: z.string().trim().min(1).max(100),
  productMmk: z.number().int().min(0).max(2_147_483_647),
  cashBackMmk: z.number().int().min(0).max(2_147_483_647),
  transferDate: z.string().max(20).nullable(),
})).min(1).max(COD_STATEMENT_MAX);

const applySchema = z.object({
  lines: codStatementLinesSchema,
  reference: z.string().trim().min(1).max(150),
  orderIds: z.array(z.string().min(1).max(100)).min(1).max(200),
  complete: z.boolean(),
});

export type CodStatementApplyResult = { remitted: number; receivedMmk: number; completed: number; completeFailures: { code: string; error: unknown }[] };

/**
 * Áp dụng đối soát cho các đơn đã chọn trong bảng xem trước. Đơn "Đang giao" chỉ được hoàn tất khi `complete` bật
 * (người dùng xác nhận); hoàn tất lỗi → bỏ đơn đó, báo lại. Đối soát tiền về: tất cả hoặc không (remitCodBulk).
 */
export async function applyCodStatement(raw: unknown, actor: { userId: string; role: Role }): Promise<CodStatementApplyResult> {
  assertCan(actor.role);
  const input = applySchema.parse(raw);
  const chosen = new Set(input.orderIds);
  const rows = (await planCodStatement(input.lines, actor)).filter((r) => r.orderId && chosen.has(r.orderId) && (r.status === "ready" || (r.status === "complete" && input.complete)));
  if (rows.length === 0) throw new Error("Không có đơn nào trong file sẵn sàng đối soát. Bấm Kiểm tra file để xem lại.");
  const completeFailures: CodStatementApplyResult["completeFailures"] = [];
  const toRemit: CodStatementRow[] = [];
  for (const row of rows) {
    if (row.status === "complete") {
      try {
        await transitionOrder(row.orderId!, "complete", actor);
      } catch (error) {
        completeFailures.push({ code: row.code!, error });
        continue;
      }
    }
    toRemit.push(row);
  }
  if (toRemit.length > 0) {
    await remitCodBulk({ reference: input.reference, items: toRemit.map((r) => ({ orderId: r.orderId!, feeMmk: r.feeMmk })) }, actor);
  }
  return {
    remitted: toRemit.length,
    receivedMmk: toRemit.reduce((s, r) => s + r.cashBackMmk, 0),
    completed: rows.filter((r) => r.status === "complete").length - completeFailures.length,
    completeFailures,
  };
}

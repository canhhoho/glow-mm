"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { ZodError } from "zod";
import { prisma } from "@/lib/db";
import { can } from "@/server/auth/roles";
import { ForbiddenError, requirePermission } from "@/server/auth/session";
import type { ActionState } from "@/server/inventory/actions";
import { bulkTransition, BULK_TRANSITIONS, type BulkState } from "./bulk";
import { OrderError } from "./errors";
import { orderErrorText } from "./error-text";
import { createOrder } from "./orders";
import { PickError, savePickManifests } from "./picking";
import { returnItems } from "./returns";
import { TRANSITIONS, type TransitionName } from "./state-machine";
import { transitionOrder } from "./transitions";
import { remitCod, remitCodBulk, settleCodException } from "./cod";
import { applyCodStatement, codStatementLinesSchema, planCodStatement, readCodStatementFile, type CodStatementRow } from "./cod-statement";
import { parseCodStatement, suggestCodReference, CodStatementFormatError, type CodStatementLine, type CodStatementParseError } from "./cod-statement-parse";
import { setShippingPayer } from "./shipping-payer";
import { updateTracking } from "./tracking";
import { recordRefund } from "./refunds";
import { updateOrderRecipient } from "./recipient";
import { applyBulkTracking, planBulkTracking, type TrackingState } from "./bulk-tracking";
import { releaseReadyPreorders } from "./preorder-release";
import { salesBlockDays } from "@/server/inventory/documents";

/** Server Action cho admin đơn hàng. Quyền luôn kiểm ở đây (requirePermission) và lần nữa trong domain. */

export async function updateTrackingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orderId = String(formData.get("orderId"));
  try {
    const user = await requirePermission("orders:ship");
    await updateTracking(Object.fromEntries(formData), { userId: user.id, role: user.role });
  } catch (e) { return { error: await message(e) }; }
  revalidatePath(`/admin/orders/${orderId}`);
  return { ok: "saved" };
}

async function message(e: unknown): Promise<string> {
  if (e instanceof OrderError) return orderErrorText(e);
  if (e instanceof ZodError) return e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  if (e instanceof Error) return e.message;
  return String(e);
}

/** payload = JSON đơn (form nhiều dòng). Giá/phí ship tính lại ở server. */
export async function createOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let id: string;
  try {
    const user = await requirePermission("orders:create");
    const payload = JSON.parse(String(formData.get("payload") ?? "{}"));
    // CTV được gán khi tạo đơn (P10) — chỉ nhân viên có quyền gán.
    const affiliateId = field(formData, "affiliateId");
    if (affiliateId && !can(user.role, "orders:assign-affiliate")) throw new ForbiddenError("orders:assign-affiliate");
    id = (await createOrder(payload, { userId: user.id, affiliate: affiliateId ? { source: "STAFF", id: affiliateId } : undefined })).id;
  } catch (e) {
    return { error: await message(e) };
  }
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  redirect(`/admin/orders/${id}`);
}

const field = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
};

export async function remitCodAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("orders:reconcile-cod");
    const input = Object.fromEntries(formData);
    await remitCod(input, { userId: user.id, role: user.role });
    revalidatePath(`/admin/orders/${String(input.orderId)}`);
    revalidatePath("/admin/orders/cod");
    revalidatePath("/admin/orders");
    revalidatePath("/admin/reports");
    return { ok: "remitted" };
  } catch (e) { return { error: await message(e) }; }
}

/** P26 Đợt 3 — đối soát nhiều đơn COD một lần (trang Đối soát COD): ô `orderId` lặp + `fee:<id>` + `reference` chung. */
export async function remitCodBulkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("orders:reconcile-cod");
    const ids = formData.getAll("orderId").map(String);
    if (ids.length === 0) return { error: "Chưa chọn đơn nào" };
    await remitCodBulk({ reference: formData.get("reference"), items: ids.map((id) => ({ orderId: id, feeMmk: formData.get(`fee:${id}`) || 0 })) }, { userId: user.id, role: user.role });
    for (const id of ids) revalidatePath(`/admin/orders/${id}`);
    revalidatePath("/admin/orders/cod");
    revalidatePath("/admin/orders");
    revalidatePath("/admin/reports");
    revalidatePath("/admin");
    return { ok: "remitted" };
  } catch (e) { return { error: await message(e) }; }
}

/** Kết quả trang Đối soát COD › Đối soát theo file VTP (đề xuất #4). `lines` = dữ liệu file đã đọc, gửi lại khi áp dụng. */
export type CodStatementState =
  | {
      error?: string;
      mode?: "preview" | "apply";
      rows?: CodStatementRow[];
      lines?: CodStatementLine[];
      parseErrors?: CodStatementParseError[];
      tooMany?: boolean;
      reference?: string;
      nonce?: number;
      done?: { remitted: number; receivedMmk: number; completed: number; failures: string[] };
    }
  | undefined;

export async function codStatementAction(_prev: CodStatementState, formData: FormData): Promise<CodStatementState> {
  try {
    const user = await requirePermission("orders:reconcile-cod");
    const actor = { userId: user.id, role: user.role };
    if (formData.get("mode") !== "apply") {
      const parsed = parseCodStatement(await readCodStatementFile(formData.get("file")));
      const rows = await planCodStatement(parsed.lines, actor);
      return { mode: "preview", rows, lines: parsed.lines, parseErrors: parsed.errors, tooMany: parsed.tooMany, reference: suggestCodReference(parsed), nonce: Date.now() };
    }
    const lines = codStatementLinesSchema.parse(JSON.parse(String(formData.get("lines") ?? "[]")));
    const orderIds = formData.getAll("orderId").map(String);
    if (orderIds.length === 0) return { error: "Chưa chọn đơn nào" };
    const complete = formData.get("complete") === "on";
    if (complete) await requirePermission("orders:ship");
    const reference = String(formData.get("reference") ?? "");
    const result = await applyCodStatement({ lines, reference, orderIds, complete }, actor);
    revalidatePath("/admin/orders/cod");
    revalidatePath("/admin/orders");
    revalidatePath("/admin/reports");
    revalidatePath("/admin");
    const failures = await Promise.all(result.completeFailures.map(async (f) => `${f.code}: ${await message(f.error)}`));
    return {
      mode: "apply",
      rows: await planCodStatement(lines, actor),
      lines,
      reference,
      nonce: Date.now(),
      done: { remitted: result.remitted, receivedMmk: result.receivedMmk, completed: result.completed, failures },
    };
  } catch (e) {
    if (e instanceof CodStatementFormatError) return { error: e.message };
    if (e instanceof SyntaxError) return { error: "Dữ liệu file không hợp lệ. Bấm Kiểm tra file lại." };
    return { error: await message(e) };
  }
}

export async function settleCodExceptionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("orders:reconcile-cod");
    const input = Object.fromEntries(formData);
    await settleCodException(input, { userId: user.id, role: user.role });
    revalidatePath(`/admin/orders/${String(input.orderId)}`);
    revalidatePath("/admin/orders/cod");
    revalidatePath("/admin/reports");
    revalidatePath("/admin");
    return { ok: "remitted" };
  } catch (e) { return { error: await message(e) }; }
}

export async function setShippingPayerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("orders:ship");
    const input = Object.fromEntries(formData);
    await setShippingPayer(input, { userId: user.id, role: user.role });
    revalidatePath(`/admin/orders/${String(input.orderId)}`);
    revalidatePath(`/admin/orders/${String(input.orderId)}/label`);
    revalidatePath("/admin/orders/export");
    return { ok: "saved" };
  } catch (e) { return { error: await message(e) }; }
}

/**
 * P26 Đợt 2: nhập mã vận đơn hàng loạt. `mode=preview` chỉ đọc (Kiểm tra); `mode=apply` bàn giao / cập nhật mã từng đơn
 * (mỗi đơn một transaction, kết quả riêng — bulk-tracking.ts).
 */
export async function bulkTrackingAction(_prev: TrackingState, formData: FormData): Promise<TrackingState> {
  const input = { text: String(formData.get("text") ?? ""), carrier: String(formData.get("carrier") ?? "") };
  try {
    const user = await requirePermission("orders:ship");
    const actor = { userId: user.id, role: user.role };
    if (formData.get("mode") !== "apply") {
      const plan = await planBulkTracking(input, actor);
      return { mode: "preview", rows: plan.rows, parseErrors: plan.errors, tooMany: plan.tooMany };
    }
    const { plan, results } = await applyBulkTracking(input, actor);
    revalidatePath("/admin/orders");
    revalidatePath("/admin");
    return {
      mode: "apply",
      rows: plan.rows,
      parseErrors: plan.errors,
      tooMany: plan.tooMany,
      results: await Promise.all(results.map(async (r) => (r.ok ? { line: r.line, code: r.code, ok: true, action: r.action } : { line: r.line, code: r.code, ok: false, message: await message(r.error) }))),
    };
  } catch (e) {
    return { error: await message(e) };
  }
}

/** P26 Đợt 2: sửa thông tin giao nhận trước khi bàn giao (cùng ô kiểm với tạo đơn). */
export async function updateOrderRecipientAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orderId = String(formData.get("orderId"));
  try {
    const user = await requirePermission("orders:create");
    await updateOrderRecipient(Object.fromEntries(formData), { userId: user.id, role: user.role });
  } catch (e) { return { error: await message(e) }; }
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath(`/admin/orders/${orderId}/label`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin/orders/export");
  revalidatePath("/admin/orders/preorders");
  return { ok: "saved" };
}

/** P26 Đợt 2: ghi nhận đã hoàn tiền cho khách (đơn chuyển khoản đã thu rồi huỷ / trả hết hàng). */
export async function recordRefundAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orderId = String(formData.get("orderId"));
  try {
    const user = await requirePermission("orders:confirm-payment");
    await recordRefund(Object.fromEntries(formData), { userId: user.id, role: user.role });
  } catch (e) { return { error: await message(e) }; }
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  return { ok: "refunded" };
}

export async function transitionOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  const name = String(formData.get("transition")) as TransitionName;
  try {
    if (!(name in TRANSITIONS)) return { error: "transition" };
    const user = await requirePermission(TRANSITIONS[name].permission);
    await transitionOrder(
      id,
      name,
      { userId: user.id, role: user.role },
      {
        note: field(formData, "note"),
        reason: field(formData, "reason"),
        carrier: field(formData, "carrier"),
        trackingNo: field(formData, "trackingNo"),
        fromLocationId: field(formData, "fromLocationId"),
      },
    );
  } catch (e) {
    return { error: await message(e) };
  }
  revalidatePath(`/admin/orders/${id}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin/orders/preorders"); // QT3: đơn chuyển khỏi danh sách chờ hàng
  revalidatePath("/admin");
  // 16/11: bàn giao bằng lô giá vốn tạm → vẫn xong, báo rõ (lợi nhuận đơn là tạm tính).
  if (name === "ship") {
    const estimated = await prisma.orderAllocation.count({ where: { orderItem: { orderId: id }, costStatus: "ESTIMATED" } });
    if (estimated) return { ok: (await getTranslations("Orders"))("estimatedCostShipped", { count: estimated }) };
  }
  return { ok: name };
}

/** DT: xác nhận COD / bàn giao / hoàn tất nhiều đơn; `ids` lặp lại, mỗi đơn xử lý riêng (bulk.ts). */
export async function bulkTransitionAction(_prev: BulkState, formData: FormData): Promise<BulkState> {
  const transition = String(formData.get("transition"));
  try {
    if (!(BULK_TRANSITIONS as readonly string[]).includes(transition)) return { error: "transition" };
    const user = await requirePermission(TRANSITIONS[transition as TransitionName].permission);
    const results = await bulkTransition(
      { transition, ids: formData.getAll("ids").map(String), carrier: field(formData, "carrier") },
      { userId: user.id, role: user.role },
    );
    const failed = await Promise.all(
      results.flatMap((r) => (r.ok ? [] : [message(r.error).then((m) => ({ code: r.code, message: m }))])),
    );
    revalidatePath("/admin/orders");
    revalidatePath("/admin");
    // 16/11: đơn bàn giao bằng lô giá vốn tạm → báo kèm kết quả.
    let warning: string | undefined;
    if (transition === "ship") {
      const okIds = results.flatMap((r) => (r.ok ? [r.id] : []));
      const estimated = okIds.length ? await prisma.orderAllocation.findMany({ where: { orderItem: { orderId: { in: okIds } }, costStatus: "ESTIMATED" }, select: { orderItem: { select: { orderId: true } } } }) : [];
      const n = new Set(estimated.map((a) => a.orderItem.orderId)).size;
      if (n) warning = (await getTranslations("Orders"))("estimatedCostOrders", { count: n });
    }
    return { done: results.length - failed.length, total: results.length, failed, warning };
  } catch (e) {
    return { error: await message(e) };
  }
}

/** D3-lite: chốt lô của phiếu soạn đang xem (ids + hash) trước khi in. Trả số đơn đã chốt hoặc lỗi. */
export async function savePickManifestsAction(ids: string[], hash: string): Promise<{ saved?: number; error?: string }> {
  try {
    const user = await requirePermission("orders:view");
    const res = await savePickManifests({ ids, hash }, { userId: user.id, role: user.role });
    revalidatePath("/admin/orders");
    return { saved: res.saved };
  } catch (e) {
    if (e instanceof PickError) return { error: (await getTranslations("Orders"))(`bulk.pickErr.${e.code}`) };
    return { error: await message(e) };
  }
}

/** Form trả hàng: mỗi dòng đơn là ô `qty:<orderItemId>`. */
export async function returnItemsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orderId = String(formData.get("orderId"));
  try {
    const user = await requirePermission("orders:return");
    const lines = [...formData.entries()]
      .filter(([k]) => k.startsWith("qty:"))
      .map(([k, v]) => ({ orderItemId: k.slice(4), qty: v }));
    await returnItems(
      orderId,
      {
        lines,
        reason: formData.get("reason"),
        toLocationId: field(formData, "toLocationId"),
        refunded: formData.get("refunded") === "on",
      },
      { userId: user.id, role: user.role },
    );
  } catch (e) {
    return { error: await message(e) };
  }
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  return { ok: "returned" };
}

/**
 * Đề xuất #3 (17/12/2026): chuyển mọi đơn đặt trước đã đủ hàng sang xử lý (theo thứ tự đặt). `documentId` (phiếu nhập đã ghi
 * sổ) → chỉ đơn có hàng trong phiếu đó; không có → mọi đơn đủ hàng (trang Đơn đặt trước).
 */
export async function releasePreordersAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let back: string;
  try {
    const user = await requirePermission(TRANSITIONS.stockArrived.permission);
    const documentId = formData.get("documentId");
    let variantIds: string[] | undefined;
    if (typeof documentId === "string" && documentId) {
      const doc = await prisma.stockDocument.findUnique({ where: { id: documentId }, select: { type: true, status: true, lines: { select: { variantId: true } } } });
      if (!doc || doc.type !== "RECEIVE" || doc.status !== "POSTED") return { error: (await getTranslations("Preorders"))("releaseNoDoc") };
      variantIds = doc.lines.map((l) => l.variantId);
    }
    const results = await releaseReadyPreorders({ now: new Date(), blockDays: await salesBlockDays(), variantIds }, { userId: user.id, role: user.role });
    revalidatePath("/admin/orders", "layout");
    revalidatePath("/admin");
    const t = await getTranslations("Preorders");
    if (results.length === 0) return { error: t("releaseNone") };
    const failed = await Promise.all(results.flatMap((r) => (r.ok ? [] : [message(r.error).then((m) => `${r.code}: ${m}`)])));
    const done = results.length - failed.length;
    if (failed.length) return { error: `${t("released", { done, total: results.length })} ${failed.join("; ")}` };
    // Trang tự làm mới sau action (khối nhắc / nút biến mất) → báo kết quả qua tham số URL.
    back = `${variantIds ? `/admin/inventory/documents/${documentId}` : "/admin/orders/preorders"}?released=${done}`;
  } catch (e) {
    return { error: await message(e) };
  }
  redirect(back);
}

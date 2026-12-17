"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { estimateBatchCost } from "./estimate";
import type { DocType } from "@/generated/prisma/client";
import { requirePermission } from "@/server/auth/session";
import type { Permission } from "@/server/auth/roles";
import { assertFeature } from "@/server/feature-guard";
import { FEATURES } from "@/lib/features";
import { cancelDocument, createDocument, postDocument, replaceDraftDocument, resolveBatchExpiry, reverseReceipt, saveReceiveDrafts } from "./documents";
import { discardFromQuarantine, restockFromQuarantine } from "./quarantine";
import { createWarehouse, setWarehouseActive, updateWarehouse } from "./warehouses";
import {
  addShipmentCost,
  allocateShipment,
  attachBatchToShipment,
  createShipment,
  markShipmentArrived,
  removeShipmentCost,
} from "./shipments";

export type ActionState = { error?: string; ok?: string } | undefined;

export async function estimateBatchCostAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    assertFeature("shipments");
    const user = await requirePermission("stock:receive");
    await estimateBatchCost(Object.fromEntries(formData), user.id);
    revalidatePath("/admin/inventory");
    revalidatePath(`/admin/inventory/batches/${String(formData.get("batchId"))}`);
    revalidatePath("/admin/reports");
    return { ok: "saved" };
  } catch (e) { return { error: message(e) }; }
}

export async function resolveBatchExpiryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    // Cờ chặn ở action (không trong hàm domain: documents.ts còn được seed/script chạy ngoài Next import).
    assertFeature("expiry");
    const user = await requirePermission("stock:receive");
    await resolveBatchExpiry(Object.fromEntries(formData), user.id);
    revalidatePath("/admin/inventory");
    revalidatePath(`/admin/inventory/batches/${String(formData.get("batchId"))}`);
    revalidatePath("/admin/alerts");
    return { ok: "saved" };
  } catch (e) { return { error: message(e) }; }
}

const DOC_PERMISSION: Record<DocType, Permission> = {
  RECEIVE: "stock:receive",
  TRANSFER: "stock:transfer",
  ISSUE: "stock:issue",
  ADJUST: "stock:adjust",
  RETURN: "orders:return",
};

function message(e: unknown): string {
  if (e instanceof ZodError) return e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  if (e instanceof Error) return e.message;
  return String(e);
}

// ───────────────────────── Kho (P24) ─────────────────────────

/** Kho đổi → mọi trang chọn kho + tồn bán storefront (tồn tính theo kho của SP). */
function warehousesChanged() {
  revalidatePath("/admin/settings/warehouses");
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/products");
}

export async function createWarehouseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("settings:manage");
    await createWarehouse(Object.fromEntries(formData), user.id);
  } catch (e) {
    return { error: message(e) };
  }
  warehousesChanged();
  return { ok: "created" };
}

export async function updateWarehouseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("settings:manage");
    await updateWarehouse({ id: formData.get("id"), name: formData.get("name"), pricingMode: formData.get("pricingMode") || undefined }, user.id);
  } catch (e) {
    return { error: message(e) };
  }
  warehousesChanged();
  return { ok: "saved" };
}

export async function setWarehouseActiveAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("settings:manage");
    await setWarehouseActive({ id: formData.get("id"), active: formData.get("active") === "1" }, user.id);
  } catch (e) {
    return { error: message(e) };
  }
  warehousesChanged();
  return { ok: "saved" };
}

/** Chuyến hàng đang tắt (`lib/features.ts`): bỏ `shipmentId` + "Cước tạm tính" khỏi payload phiếu nhập (JSON từ client). */
function withoutShipmentFields<T>(payload: T): T {
  if (FEATURES.shipments || !payload || typeof payload !== "object") return payload;
  const rest = { ...(payload as Record<string, unknown>) };
  delete rest.shipmentId;
  delete rest.estimatedShipMmkPerKg;
  return rest as T;
}

/** payload = JSON của phiếu (từ form nhiều dòng). */
/** Phiếu nhập tách nhiều kho → về danh sách nháp kèm thông báo; một phiếu → vào chi tiết phiếu. */
function receiveRedirect(docs: { id: string }[], suffix = ""): string {
  return docs.length > 1 ? `/admin/inventory/documents?status=DRAFT&split=${docs.length}` : `/admin/inventory/documents/${docs[0].id}${suffix}`;
}

export async function createDocumentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let target: string;
  try {
    const payload = withoutShipmentFields(JSON.parse(String(formData.get("payload") ?? "{}")));
    const type = payload?.type as DocType;
    if (!DOC_PERMISSION[type]) return { error: "Loại phiếu không hợp lệ" };
    const user = await requirePermission(DOC_PERMISSION[type]);
    // "Huỷ và tạo lại" phiếu nháp (#5): `replacesId` trong payload → tạo phiếu mới + huỷ phiếu cũ cùng một giao dịch.
    const replacesId = typeof payload?.replacesId === "string" ? payload.replacesId : undefined;
    if (type === "RECEIVE" && !replacesId) {
      // Mỗi dòng có kho riêng → tự tách mỗi kho một phiếu nháp (một transaction).
      const { documents } = await saveReceiveDrafts(payload, user.id);
      revalidatePath("/admin/inventory/documents");
      target = receiveRedirect(documents);
    } else {
      const doc = replacesId ? await replaceDraftDocument(replacesId, payload, user.id) : await createDocument(payload, user.id);
      if (replacesId) revalidatePath("/admin/inventory/documents");
      target = `/admin/inventory/documents/${doc.id}`;
    }
  } catch (e) {
    return { error: message(e) };
  }
  redirect(target);
}

async function permissionForDoc(documentId: string): Promise<Permission> {
  const { prisma } = await import("@/lib/db");
  const doc = await prisma.stockDocument.findUniqueOrThrow({ where: { id: documentId }, select: { type: true } });
  return DOC_PERMISSION[doc.type];
}

export async function postDocumentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  try {
    const user = await requirePermission(await permissionForDoc(id));
    await postDocument(id, user.id);
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath(`/admin/inventory/documents/${id}`);
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/reports");
  return { ok: "posted" };
}

export async function cancelDocumentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  try {
    const user = await requirePermission(await permissionForDoc(id));
    await cancelDocument(id, user.id);
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath(`/admin/inventory/documents/${id}`);
  revalidatePath("/admin/inventory/documents");
  revalidatePath("/admin/inventory");
  return { ok: "cancelled" };
}

/**
 * P26: đảo phiếu NHẬP đã ghi sổ (phiếu điều chỉnh trừ đúng SL) + tuỳ chọn tạo nháp nhập lại → mở trang sửa nháp đó.
 * Đảo = trừ tồn nên cần quyền điều chỉnh kho (cùng vai trò với nhập kho).
 */
export async function reverseReceiptAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  let target: string;
  try {
    const user = await requirePermission("stock:adjust");
    const res = await reverseReceipt({ id, reason: formData.get("reason"), redo: formData.get("redo") === "on" }, user.id);
    target = res.redo ? `/admin/inventory/documents/${res.redo.id}/edit` : `/admin/inventory/documents/${id}`;
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath("/admin/inventory/documents");
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/reports");
  redirect(target);
}

/** Sửa phiếu NHẬP đang nháp (form nhập nhiều SP, `payload` như lúc tạo + `id`). */
export async function updateDocumentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id") ?? "");
  let target: string;
  try {
    const user = await requirePermission("stock:receive");
    const { documents } = await saveReceiveDrafts(withoutShipmentFields(JSON.parse(String(formData.get("payload") ?? "{}"))), user.id, { documentId: id });
    target = receiveRedirect(documents, "?updated=1");
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath(`/admin/inventory/documents/${id}`);
  revalidatePath("/admin/inventory/documents");
  redirect(target);
}

// ── Chuyến hàng ──

export async function createShipmentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let id: string;
  try {
    assertFeature("shipments");
    await requirePermission("shipment:manage");
    id = (
      await createShipment({
        code: formData.get("code"),
        allocationMethod: formData.get("allocationMethod") || undefined,
        departedAt: formData.get("departedAt") || undefined,
        note: formData.get("note") || undefined,
      })
    ).id;
  } catch (e) {
    return { error: message(e) };
  }
  redirect(`/admin/shipments/${id}`);
}

export async function addShipmentCostAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const shipmentId = String(formData.get("shipmentId"));
  try {
    assertFeature("shipments");
    await requirePermission("shipment:manage");
    await addShipmentCost({
      shipmentId,
      type: formData.get("type"),
      amountVnd: formData.get("amountVnd"),
      note: formData.get("note") || undefined,
    });
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath(`/admin/shipments/${shipmentId}`);
  return { ok: "added" };
}

export async function removeShipmentCostAction(formData: FormData) {
  assertFeature("shipments");
  await requirePermission("shipment:manage");
  const shipmentId = String(formData.get("shipmentId"));
  await removeShipmentCost(String(formData.get("costId")));
  revalidatePath(`/admin/shipments/${shipmentId}`);
}

export async function allocateShipmentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const shipmentId = String(formData.get("shipmentId"));
  try {
    assertFeature("shipments");
    const user = await requirePermission("shipment:manage");
    const method = formData.get("allocationMethod");
    if (method !== "BY_VALUE" && method !== "BY_QTY" && method !== "BY_WEIGHT") throw new Error("Cách phân bổ không hợp lệ");
    await allocateShipment(shipmentId, user.id, method);
    revalidatePath("/admin/inventory");
    revalidatePath("/admin/reports");
    revalidatePath("/admin/inventory/batches/[id]", "page");
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath(`/admin/shipments/${shipmentId}`);
  return { ok: "allocated" };
}

export async function attachBatchAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const shipmentId = String(formData.get("shipmentId"));
  try {
    assertFeature("shipments");
    const user = await requirePermission("shipment:manage");
    await attachBatchToShipment({ shipmentId, batchId: formData.get("batchId") }, user.id);
  } catch (e) { return { error: message(e) }; }
  revalidatePath(`/admin/shipments/${shipmentId}`);
  revalidatePath("/admin/inventory/batches/[id]", "page");
  return { ok: "attached" };
}

// ── Khu Chờ kiểm tra (hàng trả) ──

const quarantineFields = (fd: FormData) => ({
  batchId: fd.get("batchId"),
  fromId: fd.get("fromId"),
  qty: fd.get("qty"),
  stockType: fd.get("stockType") || undefined,
});

export async function restockAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("stock:transfer");
    await restockFromQuarantine({ ...quarantineFields(formData), toId: formData.get("toId") }, user.id);
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath("/admin/inventory/quarantine");
  return { ok: "restocked" };
}

export async function discardAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("stock:issue");
    await discardFromQuarantine({ ...quarantineFields(formData), reason: formData.get("reason") }, user.id);
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath("/admin/inventory/quarantine");
  return { ok: "discarded" };
}

export async function markArrivedAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const shipmentId = String(formData.get("shipmentId"));
  try {
    assertFeature("shipments");
    const user = await requirePermission("shipment:manage");
    await markShipmentArrived(shipmentId, user.id);
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath(`/admin/shipments/${shipmentId}`);
  revalidatePath("/admin/shipments");
  return { ok: "arrived" };
}

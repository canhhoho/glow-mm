"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { requirePermission } from "@/server/auth/session";
import type { ActionState } from "@/server/inventory/actions";
import { percentToBp } from "@/server/affiliates/commission";
import { NUMERIC_SETTING_KEYS, PERCENT_SETTING_KEYS, saveSettings } from "./settings";

export async function saveSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission("settings:manage");
    const raw: Record<string, unknown> = Object.fromEntries(NUMERIC_SETTING_KEYS.map((k) => [k, formData.get(k)]));
    // Ô nhập theo % → lưu phần vạn.
    for (const k of PERCENT_SETTING_KEYS) raw[k] = percentToBp(Number(formData.get(k)));
    raw["payment.bankInstructions"] = formData.get("payment.bankInstructions") ?? "";
    raw["store.checkoutEnabled"] = formData.get("store.checkoutEnabled") === "on";
    raw["orders.requirePickList"] = formData.get("orders.requirePickList") === "on";
    raw["catalog.twoStepApproval"] = formData.get("catalog.twoStepApproval") === "on";
    await saveSettings(raw, user.id);
  } catch (e) {
    // Key cài đặt (vd "expiry.warnDays") là tên kỹ thuật → chỉ hiện câu báo lỗi.
    if (e instanceof ZodError) return { error: e.issues.map((i) => i.message).join("; ") };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/admin/settings");
  return { ok: "saved" };
}

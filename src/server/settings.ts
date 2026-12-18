import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { toUnicode } from "@/lib/myanmar";

/** Giá trị mặc định khi bảng Setting chưa có key (PLAN.md: quyết định đã chốt). */
export const SETTING_DEFAULTS = {
  "expiry.blockDays": 90,
  "expiry.warnDays": 180,
  "reservation.transferHours": 24,
  "cod.confirmHours": 24,
  /** QT3: số cái tối đa nhận đặt trước cho mỗi biến thể hết hàng (biến thể đặt hạn mức riêng thì dùng số riêng). 0 = không nhận. */
  "preorder.defaultLimit": 20,
  "pricing.roundTo": 100,
  /** D1: bản xem trước giá hết hạn sau số ngày này (đầu vào đổi thì dòng bị chặn bất kể hạn). */
  "pricing.previewDays": 3,
  "reorder.coverDays": 30,
  "reorder.salesWindowDays": 60,
  /**
   * 20/11/2026 (audit #1): ngưỡng chung cho mọi phân loại — Cảnh báo "Tồn thấp" (khả dụng ≤ ngưỡng) và "Gợi ý đặt hàng"
   * (thời gian hàng về, tồn an toàn). Thay các cột Variant.lowStockAt / leadTimeDays / safetyStock (không có nơi sửa).
   */
  "reorder.lowStockAt": 5,
  "reorder.leadTimeDays": 21,
  "reorder.safetyStock": 0,
  /** Số ngày sau khi đơn hoàn thành mới tính hoa hồng CTV là đến hạn (chờ đổi trả) — P10. */
  "affiliate.holdDays": 7,
  /** % tầng trên (P11): cấp trên hưởng trên tiền hàng đơn của CTV mình tuyển — phần vạn (200 = 2%). */
  "affiliate.uplineRateBp": 200,
  /** % bán hàng điền sẵn khi duyệt CTV đăng ký qua link mời — phần vạn (1000 = 10%). */
  "affiliate.defaultRateBp": 1000,
} as const;

export type NumericSettingKey = keyof typeof SETTING_DEFAULTS;
export const NUMERIC_SETTING_KEYS = Object.keys(SETTING_DEFAULTS) as NumericSettingKey[];
/** Cài đặt lưu phần vạn nhưng nhập/hiển thị theo % (trang Cài đặt đổi qua lại). */
export const PERCENT_SETTING_KEYS: NumericSettingKey[] = ["affiliate.uplineRateBp", "affiliate.defaultRateBp"];

export async function getNumberSetting(key: NumericSettingKey): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key } });
  const v = row?.value;
  return typeof v === "number" && Number.isFinite(v) ? v : SETTING_DEFAULTS[key];
}

/**
 * Cài đặt bật/tắt. `store.checkoutEnabled`: nhận đơn web (tắt khi bảo trì / chuyển server; đơn tạo tay không bị chặn).
 * `orders.requirePickList` (D3-lite): bắt buộc in phiếu soạn (chốt lô) trước khi bàn giao — mặc định tắt.
 * `catalog.twoStepApproval` (đề xuất #1, 17/12/2026): sửa SP đã duyệt / giá / ảnh phải "Gửi duyệt" rồi "Duyệt". Mặc định
 * TẮT từ 18/12/2026 (chủ shop: chỉ một người làm SP) → người có quyền duyệt lưu là áp dụng ngay (hệ thống tự gửi + tự duyệt,
 * vẫn kiểm điều kiện mở bán và ghi nhật ký) — xem `catalog/single-step.ts`. Bật lại khi có người khác soạn SP.
 * Seed (DB dev/test) ghi sẵn `true` để E2E giữ luồng hai bước; production không chạy seed.
 */
const BOOL_DEFAULTS = { "store.checkoutEnabled": true, "orders.requirePickList": false, "catalog.twoStepApproval": false } as const;
export type BoolSettingKey = keyof typeof BOOL_DEFAULTS;

export async function getBoolSetting(key: BoolSettingKey): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { key } });
  return typeof row?.value === "boolean" ? row.value : BOOL_DEFAULTS[key];
}

export async function getStringSetting(key: "payment.bankInstructions"): Promise<string> {
  const row = await prisma.setting.findUnique({ where: { key } });
  return typeof row?.value === "string" ? row.value : "";
}

/** Toàn bộ cài đặt (giá trị đang dùng, kể cả mặc định) cho trang /admin/settings. */
export async function getAllSettings() {
  const rows = await prisma.setting.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const numbers = Object.fromEntries(
    NUMERIC_SETTING_KEYS.map((k) => {
      const v = byKey.get(k);
      return [k, typeof v === "number" && Number.isFinite(v) ? v : SETTING_DEFAULTS[k]];
    }),
  ) as Record<NumericSettingKey, number>;
  const bank = byKey.get("payment.bankInstructions");
  const checkout = byKey.get("store.checkoutEnabled");
  const requirePick = byKey.get("orders.requirePickList");
  const twoStep = byKey.get("catalog.twoStepApproval");
  return {
    requirePickList: typeof requirePick === "boolean" ? requirePick : false,
    twoStepApproval: typeof twoStep === "boolean" ? twoStep : BOOL_DEFAULTS["catalog.twoStepApproval"],
    numbers,
    bankInstructions: typeof bank === "string" ? bank : "",
    checkoutEnabled: typeof checkout === "boolean" ? checkout : true,
  };
}

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

export const settingsSchema = z
  .object({
    "expiry.blockDays": int(0, 730),
    "expiry.warnDays": int(0, 1095),
    "reservation.transferHours": int(1, 168),
    "cod.confirmHours": int(1, 168),
    "preorder.defaultLimit": int(0, 100_000),
    "pricing.roundTo": int(1, 100_000),
    "pricing.previewDays": int(1, 30),
    "reorder.coverDays": int(0, 365),
    "reorder.salesWindowDays": int(7, 365),
    "reorder.lowStockAt": int(0, 100_000),
    "reorder.leadTimeDays": int(0, 365),
    "reorder.safetyStock": int(0, 100_000),
    "affiliate.holdDays": int(0, 90),
    "affiliate.uplineRateBp": int(0, 2000),
    "affiliate.defaultRateBp": int(0, 5000),
    "payment.bankInstructions": z.string().trim().max(1000).transform(toUnicode),
    // Không gửi → giữ nguyên giá trị hiện tại.
    "store.checkoutEnabled": z.boolean().optional(),
    "orders.requirePickList": z.boolean().optional(),
    "catalog.twoStepApproval": z.boolean().optional(),
  })
  .refine((s) => s["expiry.warnDays"] >= s["expiry.blockDays"], {
    path: ["expiry.warnDays"],
    message: "Ngưỡng cảnh báo phải ≥ ngưỡng ngừng bán",
  });

/** Lưu toàn bộ cài đặt (một transaction) + ghi audit những key thay đổi. */
export async function saveSettings(raw: unknown, userId: string) {
  const input = settingsSchema.parse(raw);
  const before = await getAllSettings();
  const changed: Record<string, { from: number | string | boolean; to: number | string | boolean }> = {};
  for (const k of NUMERIC_SETTING_KEYS) {
    if (before.numbers[k] !== input[k]) changed[k] = { from: before.numbers[k], to: input[k] };
  }
  if (before.bankInstructions !== input["payment.bankInstructions"]) {
    changed["payment.bankInstructions"] = { from: before.bankInstructions, to: input["payment.bankInstructions"] };
  }
  const checkout = input["store.checkoutEnabled"];
  if (checkout !== undefined && checkout !== before.checkoutEnabled) {
    changed["store.checkoutEnabled"] = { from: before.checkoutEnabled, to: checkout };
  }
  const requirePick = input["orders.requirePickList"];
  if (requirePick !== undefined && requirePick !== before.requirePickList) {
    changed["orders.requirePickList"] = { from: before.requirePickList, to: requirePick };
  }
  const twoStep = input["catalog.twoStepApproval"];
  if (twoStep !== undefined && twoStep !== before.twoStepApproval) {
    changed["catalog.twoStepApproval"] = { from: before.twoStepApproval, to: twoStep };
  }
  if (Object.keys(changed).length === 0) return changed;

  await prisma.$transaction([
    ...Object.keys(changed).map((key) =>
      prisma.setting.upsert({
        where: { key },
        update: { value: changed[key].to },
        create: { key, value: changed[key].to },
      }),
    ),
    prisma.auditLog.create({ data: { userId, action: "settings.save", entity: "Setting", data: changed } }),
  ]);
  return changed;
}

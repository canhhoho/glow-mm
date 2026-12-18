/**
 * Dán giá bán từ Excel/Google Sheets vào bảng Đặt giá thủ công (hàm thuần, dùng ở client — 18/12/2026).
 * Thứ tự cột: SKU · Giá muốn bán (MMK) · CTV (MMK/sp) · [Vận chuyển (MMK/sp)]. Ô trống = giữ nguyên giá trị đang có.
 * Chỉ điền ô trên trình duyệt (giá muốn bán → lãi theo đúng hàm của máy chủ); máy chủ tính lại khi lưu.
 */
import { parseIntLoose, splitLine } from "@/lib/receive-paste";

export type PastedPrice = { line: number; sku: string; target: number | null; ctv: number | null; ship: number | null };
export type PricePasteErrorCode = "number" | "empty";
export type PricePasteResult = {
  rows: PastedPrice[];
  /** SKU không có trong bảng này (vd thuộc kho khác trên cùng trang) — bỏ qua, không phải lỗi. */
  skipped: { line: number; sku: string }[];
  errors: { line: number; code: PricePasteErrorCode; value?: string }[];
};

/** `skus`: SKU của bảng đang dán (so khớp không phân biệt hoa thường; trả về đúng chữ của hệ thống). */
export function parsePricePaste(text: string, skus: Iterable<string>): PricePasteResult {
  const bySku = new Map([...skus].map((s) => [s.toUpperCase(), s]));
  const result: PricePasteResult = { rows: [], skipped: [], errors: [] };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  lines.forEach((rawLine, i) => {
    const line = i + 1;
    if (!rawLine.trim()) return;
    const [skuRaw = "", ...cells] = splitLine(rawLine);
    const [targetRaw = "", ctvRaw = "", shipRaw = ""] = cells;
    const sku = bySku.get(skuRaw.toUpperCase());
    if (!sku) {
      const nothingYet = result.rows.length + result.skipped.length + result.errors.length === 0;
      // Dòng tiêu đề ở đầu (ô giá không phải số) → bỏ qua.
      if (nothingYet && targetRaw && parseIntLoose(targetRaw) === null) return;
      if (skuRaw) result.skipped.push({ line, sku: skuRaw });
      return;
    }
    const nums: (number | null)[] = [];
    for (const raw of [targetRaw, ctvRaw, shipRaw]) {
      if (!raw) {
        nums.push(null);
        continue;
      }
      const n = parseIntLoose(raw);
      if (n === null) return void result.errors.push({ line, code: "number", value: raw });
      nums.push(n);
    }
    const [target, ctv, ship] = nums;
    if (target === null && ctv === null && ship === null) return void result.errors.push({ line, code: "empty", value: sku });
    if (target === 0) return void result.errors.push({ line, code: "number", value: targetRaw });
    result.rows.push({ line, sku, target, ctv, ship });
  });
  return result;
}

/**
 * Đề xuất #4 — đọc bảng đối soát COD VTP Myanmar (file "Cash back" VTP gửi shop, mẫu thật 17/12/2026: một sheet, hàng tiêu đề
 * Online Shop Name · CUS CODE · Code · Date · Name · Phone Number · Address · Tổng thu (COD) · Original Deli Fees · Product Amt ·
 * Cash back for customer · Transfer Date). Hàm thuần (không DB, không Next) — test bằng Vitest.
 *
 * Ý nghĩa cột (đối chiếu số liệu file mẫu: Tổng thu = Product Amt + Original Deli Fees ở mọi dòng):
 *  - Code = mã vận đơn VTP (= `Delivery.trackingNo`);
 *  - Product Amt = tiền hàng VTP thu hộ (= số COD web gửi VTP lúc xuất file = `Order.totalMmk`); 0 = đơn trả trước, VTP chỉ thu phí ship;
 *  - Cash back for customer = tiền VTP chuyển về shop; Product Amt − Cash back = phí hãng trừ vào tiền shop (file mẫu: 0, phí ship do người nhận trả).
 */

export const COD_STATEMENT_MAX = 500;

export type CodStatementLine = {
  line: number;
  trackingNo: string;
  productMmk: number;
  cashBackMmk: number;
  transferDate: string | null;
};

export type CodStatementParseError = { line: number; reason: "noTracking" | "badAmount" | "cashBackOver" | "duplicate"; raw: string };

export type CodStatementParse = { lines: CodStatementLine[]; errors: CodStatementParseError[]; tooMany: boolean; account: string | null };

const norm = (v: unknown) => String(v ?? "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");

/** Tiêu đề đúng như file VTP gửi (không đoán tên cột khác). */
const HEADERS = {
  trackingNo: "code",
  productMmk: "product amt",
  cashBackMmk: "cash back for customer",
  transferDate: "transfer date",
  account: "cus code",
} as const;

export class CodStatementFormatError extends Error {}

function amount(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  const text = String(value ?? "").trim().replace(/[,\s]/g, "");
  return /^\d{1,12}$/.test(text) ? Number(text) : null;
}

function trackingText(value: unknown): string {
  if (typeof value === "number") return Number.isSafeInteger(value) ? String(value) : "";
  return String(value ?? "").trim().replace(/\s+/g, "");
}

function dayText(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  const text = String(value ?? "").trim();
  if (!text) return null;
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (local) return `${local[3]}-${local[2].padStart(2, "0")}-${local[1].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text.slice(0, 20);
}

/** Bảng ô (Excel hoặc CSV) → dòng đối soát. Bỏ qua phần trên hàng tiêu đề và dòng trống; dòng lỗi báo riêng, không chặn dòng khác. */
export function parseCodStatement(rows: unknown[][]): CodStatementParse {
  const headerIndex = rows.slice(0, 20).findIndex((r) => {
    const keys = r.map(norm);
    return keys.includes(HEADERS.trackingNo) && keys.includes(HEADERS.productMmk) && keys.includes(HEADERS.cashBackMmk);
  });
  if (headerIndex < 0) throw new CodStatementFormatError("Không nhận ra bảng đối soát VTP: cần các cột Code, Product Amt và Cash back for customer.");
  const keys = rows[headerIndex].map(norm);
  const col = (h: string) => keys.indexOf(h);
  const c = { tracking: col(HEADERS.trackingNo), product: col(HEADERS.productMmk), cashBack: col(HEADERS.cashBackMmk), transfer: col(HEADERS.transferDate), account: col(HEADERS.account) };
  const lines: CodStatementLine[] = [];
  const errors: CodStatementParseError[] = [];
  const seen = new Set<string>();
  let account: string | null = null;
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row.some((v) => v != null && String(v).trim() !== "")) continue;
    const line = i + 1;
    const trackingNo = trackingText(row[c.tracking]);
    const raw = row.filter((v) => v != null && String(v).trim() !== "").map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v))).join(" · ").slice(0, 120);
    if (!trackingNo || trackingNo.length > 100) { errors.push({ line, reason: "noTracking", raw }); continue; }
    const productMmk = amount(row[c.product]);
    const cashBackMmk = amount(row[c.cashBack]);
    if (productMmk == null || cashBackMmk == null) { errors.push({ line, reason: "badAmount", raw: trackingNo }); continue; }
    if (cashBackMmk > productMmk) { errors.push({ line, reason: "cashBackOver", raw: trackingNo }); continue; }
    if (seen.has(trackingNo)) { errors.push({ line, reason: "duplicate", raw: trackingNo }); continue; }
    seen.add(trackingNo);
    if (c.account >= 0 && !account) account = String(row[c.account] ?? "").trim().slice(0, 40) || null;
    lines.push({ line, trackingNo, productMmk, cashBackMmk, transferDate: c.transfer >= 0 ? dayText(row[c.transfer]) : null });
  }
  return { lines: lines.length > COD_STATEMENT_MAX ? [] : lines, errors, tooMany: lines.length > COD_STATEMENT_MAX, account };
}

/** Mã bảng đối soát gợi ý: "VTP <mã KH> <ngày chuyển tiền>" — người dùng sửa được trước khi xác nhận. */
export function suggestCodReference(parse: Pick<CodStatementParse, "lines" | "account">): string {
  const days = [...new Set(parse.lines.map((l) => l.transferDate).filter((d): d is string => Boolean(d)))].sort();
  const fmt = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d);
  const when = days.length === 0 ? "" : days.length === 1 ? fmt(days[0]) : `${fmt(days[0])}–${fmt(days.at(-1)!)}`;
  return ["VTP", parse.account, when].filter(Boolean).join(" ").slice(0, 150);
}

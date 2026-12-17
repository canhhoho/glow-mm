/**
 * P26 Đợt 2 — đọc danh sách "mã đơn, mã vận đơn" dán từ Excel / file VTP (hàm thuần, unit test).
 * Mỗi dòng một đơn; tách bằng tab, dấu phẩy, chấm phẩy hoặc khoảng trắng. Dòng trống bỏ qua; mã đơn viết hoa.
 */
export type TrackingPasteLine = { line: number; code: string; trackingNo: string };
export type TrackingPasteError = { line: number; raw: string; reason: "parse" | "duplicate" };

export const TRACKING_PASTE_MAX = 200;

export function parseTrackingPaste(text: string): { lines: TrackingPasteLine[]; errors: TrackingPasteError[] } {
  const lines: TrackingPasteLine[] = [];
  const errors: TrackingPasteError[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((rawLine, i) => {
    const raw = rawLine.trim();
    if (!raw) return;
    const parts = raw.split(/[\t,;]+|\s+/).map((p) => p.trim()).filter(Boolean);
    const [code, trackingNo] = parts;
    if (parts.length !== 2 || !code || !trackingNo || trackingNo.length > 100 || code.length > 40) {
      errors.push({ line: i + 1, raw, reason: "parse" });
      return;
    }
    const upper = code.toUpperCase();
    if (seen.has(upper)) {
      errors.push({ line: i + 1, raw, reason: "duplicate" });
      return;
    }
    seen.add(upper);
    lines.push({ line: i + 1, code: upper, trackingNo });
  });
  return { lines, errors };
}

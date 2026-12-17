/**
 * P26 Đợt 3 — nhập ảnh hàng loạt: tên file = mã SKU (không phân biệt hoa thường).
 * `SV-SUN-50.jpg` → ảnh 1; `SV-SUN-50_2.jpg` hoặc `SV-SUN-50 (2).jpg` → ảnh thứ 2 (thứ tự trong SP).
 * Khớp nguyên tên trước (SKU có thể chứa "_"), không khớp mới bỏ hậu tố thứ tự. Hàm thuần, dùng ở trình duyệt.
 */
export type ImageTarget = { sku: string; productId: string; productName: string; images: number };
export type ImageMatch = { file: string; order: number; target: ImageTarget | null };

const SUFFIX = /(?:_|\s*\()(\d{1,2})\)?$/;

export function imageFileStem(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, "").trim().toUpperCase();
}

export function matchImageFile(name: string, bySku: Map<string, ImageTarget>): ImageMatch {
  const stem = imageFileStem(name);
  const exact = bySku.get(stem);
  if (exact) return { file: name, order: 1, target: exact };
  const m = SUFFIX.exec(stem);
  if (m) {
    const target = bySku.get(stem.slice(0, m.index).trim());
    if (target) return { file: name, order: Number(m[1]), target };
  }
  return { file: name, order: 0, target: null };
}

/** Nhóm file đã khớp theo SP, mỗi SP xếp theo thứ tự ảnh rồi tên file. */
export function groupByProduct<M extends ImageMatch>(matches: M[]): { target: ImageTarget; files: M[] }[] {
  const groups = new Map<string, { target: ImageTarget; files: M[] }>();
  for (const m of matches) {
    if (!m.target) continue;
    const g = groups.get(m.target.productId) ?? { target: m.target, files: [] };
    g.files.push(m);
    groups.set(m.target.productId, g);
  }
  for (const g of groups.values()) g.files.sort((a, b) => a.order - b.order || a.file.localeCompare(b.file));
  return [...groups.values()];
}

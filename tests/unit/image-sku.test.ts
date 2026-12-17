import { describe, expect, it } from "vitest";
import { groupByProduct, matchImageFile, type ImageTarget } from "@/lib/image-sku";

const t = (sku: string, productId = sku): ImageTarget => ({ sku, productId, productName: sku, images: 0 });
const map = new Map([t("SV-SUN-50", "p1"), t("SV-SUN-100", "p1"), t("AB_CD", "p2"), t("CREAM-2", "p3")].map((x) => [x.sku, x]));

describe("nhập ảnh hàng loạt: tên file → SKU", () => {
  it("khớp nguyên tên, không phân biệt hoa thường, bỏ đuôi file", () => {
    expect(matchImageFile("sv-sun-50.JPG", map)).toMatchObject({ order: 1, target: { productId: "p1" } });
    expect(matchImageFile("AB_CD.webp", map)).toMatchObject({ order: 1, target: { productId: "p2" } });
    expect(matchImageFile("CREAM-2.png", map)).toMatchObject({ order: 1, target: { productId: "p3" } });
  });
  it("hậu tố thứ tự _2 hoặc (2)", () => {
    expect(matchImageFile("SV-SUN-50_2.jpg", map)).toMatchObject({ order: 2, target: { sku: "SV-SUN-50" } });
    expect(matchImageFile("SV-SUN-50 (3).jpg", map)).toMatchObject({ order: 3, target: { sku: "SV-SUN-50" } });
    expect(matchImageFile("AB_CD_2.jpg", map)).toMatchObject({ order: 2, target: { sku: "AB_CD" } });
  });
  it("không khớp → target null", () => {
    expect(matchImageFile("unknown.jpg", map).target).toBeNull();
    expect(matchImageFile("SV-SUN.jpg", map).target).toBeNull();
  });
  it("nhóm theo SP (nhiều SKU cùng SP), xếp theo thứ tự", () => {
    const groups = groupByProduct(["SV-SUN-100.jpg", "SV-SUN-50_2.jpg", "SV-SUN-50.jpg", "x.jpg"].map((f) => matchImageFile(f, map)));
    expect(groups).toHaveLength(1);
    expect(groups[0].files.map((f) => f.file)).toEqual(["SV-SUN-100.jpg", "SV-SUN-50.jpg", "SV-SUN-50_2.jpg"]);
  });
});

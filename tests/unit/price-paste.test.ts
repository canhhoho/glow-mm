import { describe, expect, it } from "vitest";
import { parsePricePaste } from "@/lib/price-paste";

const SKUS = ["TC-001", "TC-020-1", "TC-053"];

describe("parsePricePaste", () => {
  it("đọc dữ liệu copy từ Excel (tab), bỏ tiêu đề + dòng trống, số có phân cách nghìn", () => {
    const text = "SKU\tGiá bán\tCTV\tVận chuyển\ntc-001\t270,000\t6,000\t0\n\nTC-020-1\t85.000\t7000\r\n";
    const r = parsePricePaste(text, SKUS);
    expect(r.errors).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.rows).toEqual([
      { line: 2, sku: "TC-001", target: 270000, ctv: 6000, ship: 0 },
      { line: 4, sku: "TC-020-1", target: 85000, ctv: 7000, ship: null },
    ]);
  });

  it("ô trống = giữ nguyên; dấu phẩy / chấm phẩy làm phân cách khi không có tab", () => {
    const r = parsePricePaste("TC-001;;8000\nTC-053,95000", SKUS);
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { line: 1, sku: "TC-001", target: null, ctv: 8000, ship: null },
      { line: 2, sku: "TC-053", target: 95000, ctv: null, ship: null },
    ]);
  });

  it("SKU không có trong bảng → bỏ qua (kho khác), không phải lỗi", () => {
    const r = parsePricePaste("TC-001\t1000\nTC-999\t2000\nTC-020-1\t3000", SKUS);
    expect(r.rows.map((x) => x.sku)).toEqual(["TC-001", "TC-020-1"]);
    expect(r.skipped).toEqual([{ line: 2, sku: "TC-999" }]);
    expect(r.errors).toEqual([]);
  });

  it("báo lỗi theo dòng: số sai, giá 0, dòng không có số nào", () => {
    const r = parsePricePaste("TC-001\t12a\nTC-001\t0\nTC-001\nTC-001\t1000\t-5", SKUS);
    expect(r.rows).toEqual([]);
    expect(r.errors.map((e) => [e.line, e.code])).toEqual([
      [1, "number"],
      [2, "number"],
      [3, "empty"],
      [4, "number"],
    ]);
  });
});

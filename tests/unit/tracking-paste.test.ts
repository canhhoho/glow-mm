import { describe, expect, it } from "vitest";
import { parseTrackingPaste } from "@/server/orders/tracking-paste";

describe("Dán mã vận đơn hàng loạt (P26 Đợt 2)", () => {
  it("tách tab / phẩy / chấm phẩy / khoảng trắng; bỏ dòng trống; mã đơn viết hoa", () => {
    const r = parseTrackingPaste("OD-2612-0001\tVTP111\r\n\n od-2612-0002 , VTP222\nOD-2612-0003;VTP333\nOD-2612-0004   VTP444");
    expect(r.errors).toEqual([]);
    expect(r.lines).toEqual([
      { line: 1, code: "OD-2612-0001", trackingNo: "VTP111" },
      { line: 3, code: "OD-2612-0002", trackingNo: "VTP222" },
      { line: 4, code: "OD-2612-0003", trackingNo: "VTP333" },
      { line: 5, code: "OD-2612-0004", trackingNo: "VTP444" },
    ]);
  });

  it("thiếu / thừa cột → lỗi dòng; mã đơn lặp → lỗi duplicate (giữ dòng đầu)", () => {
    const r = parseTrackingPaste("OD-1\nOD-2 VTP2 extra\nOD-3 VTP3\nod-3 VTP9");
    expect(r.lines).toEqual([{ line: 3, code: "OD-3", trackingNo: "VTP3" }]);
    expect(r.errors).toEqual([
      { line: 1, raw: "OD-1", reason: "parse" },
      { line: 2, raw: "OD-2 VTP2 extra", reason: "parse" },
      { line: 4, raw: "od-3 VTP9", reason: "duplicate" },
    ]);
  });
});

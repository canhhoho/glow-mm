import { describe, expect, it } from "vitest";
import { readSheet } from "read-excel-file/node";
import { parseCodStatement, suggestCodReference, CodStatementFormatError } from "@/server/orders/cod-statement-parse";
import { miniXlsx, VTP_STATEMENT_HEADER, vtpStatementRow } from "../support/mini-xlsx";

describe("đề xuất #4 — đọc bảng đối soát VTP", () => {
  it("đọc đúng cột theo tiêu đề VTP, bỏ dòng trống, mã vận đơn số → chữ, tiền chữ có dấu phẩy", () => {
    const p = parseCodStatement([
      ["Bảng đối soát"],
      VTP_STATEMENT_HEADER,
      vtpStatementRow(3503974479, 437000),
      [],
      [...vtpStatementRow("3503974480", 0).slice(0, 10), "405,000", "400,000", "16/11/2026"],
      vtpStatementRow(3503973535, 0, 0, 5200),
    ]);
    expect(p.errors).toEqual([]);
    expect(p.account).toBe("CUS0000");
    expect(p.lines).toEqual([
      { line: 3, trackingNo: "3503974479", productMmk: 437000, cashBackMmk: 437000, transferDate: "2026-11-16" },
      { line: 5, trackingNo: "3503974480", productMmk: 405000, cashBackMmk: 400000, transferDate: "2026-11-16" },
      { line: 6, trackingNo: "3503973535", productMmk: 0, cashBackMmk: 0, transferDate: "2026-11-16" },
    ]);
    expect(suggestCodReference(p)).toBe("VTP CUS0000 16/11/2026");
  });

  it("dòng lỗi báo riêng: thiếu mã, tiền sai, tiền về > tiền hàng, mã lặp", () => {
    const p = parseCodStatement([
      VTP_STATEMENT_HEADER,
      vtpStatementRow(111, 1000),
      vtpStatementRow("", 1000),
      [...vtpStatementRow(222, 0).slice(0, 10), "abc", 0, null],
      vtpStatementRow(333, 1000, 2000),
      vtpStatementRow(111, 1000),
    ]);
    expect(p.lines.map((l) => l.trackingNo)).toEqual(["111"]);
    expect(p.errors.map((e) => [e.line, e.reason])).toEqual([[3, "noTracking"], [4, "badAmount"], [5, "cashBackOver"], [6, "duplicate"]]);
  });

  it("file không phải bảng đối soát VTP → báo rõ cột cần có", () => {
    expect(() => parseCodStatement([["Mã đơn", "Số tiền"], ["OD-1", 1000]])).toThrow(CodStatementFormatError);
  });

  it("đọc được file .xlsx (ngày Excel kiểu chữ dd/mm/yyyy)", async () => {
    const rows = await readSheet(miniXlsx([VTP_STATEMENT_HEADER, vtpStatementRow("3500000001", 120000, 118000)]));
    expect(parseCodStatement(rows).lines).toEqual([{ line: 2, trackingNo: "3500000001", productMmk: 120000, cashBackMmk: 118000, transferDate: "2026-11-16" }]);
  });
});

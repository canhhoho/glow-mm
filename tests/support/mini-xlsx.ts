import { strToU8, zipSync } from "fflate";

/** Tạo file .xlsx tối thiểu một sheet (chữ = inline string, số = ô số) cho test đọc Excel — không cần thư viện ghi Excel. */
export function miniXlsx(rows: (string | number | null)[][]): Buffer {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheetRows = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => {
    if (v == null) return "";
    const ref = `${col(j)}${i + 1}`;
    return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
  }).join("")}</row>`).join("");
  const ns = "http://schemas.openxmlformats.org";
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}

/** Tiêu đề bảng đối soát VTP đúng như file thật (17/12/2026). */
export const VTP_STATEMENT_HEADER = ["Online Shop Name", "CUS CODE", null, "Code", "Date", "Name", "Phone Number", "Address", "Tổng thu (COD)", "Original Deli Fees", "Product Amt", "Cash back for customer", "Transfer Date"];

/** Một dòng bảng đối soát VTP (dữ liệu giả). */
export function vtpStatementRow(code: string | number, productMmk: number, cashBackMmk = productMmk, deliFee = 4000): (string | number | null)[] {
  return ["Test Shop", "CUS0000", null, code, "10/11/2026", "Test Customer", "09000000000", "Test address, Kamaryut, Yangon", productMmk + deliFee, deliFee, productMmk, cashBackMmk, "16/11/2026"];
}

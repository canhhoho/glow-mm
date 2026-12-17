import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { login, pickAddressAdmin } from "./helpers";
import { miniXlsx, VTP_STATEMENT_HEADER, vtpStatementRow } from "../support/mini-xlsx";

async function orderTotal(code: string) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return Number((await client.query('SELECT "totalMmk" FROM "Order" WHERE code = $1', [code])).rows[0].totalMmk);
  } finally {
    await client.end();
  }
}

/** Đơn COD tạo tay → xác nhận → bàn giao VTP kèm mã vận đơn (→ giao thành công nếu `complete`). Trả mã đơn. */
async function codOrder(page: Page, name: string, trackingNo: string, complete: boolean) {
  await page.goto("/admin/orders/new");
  await page.getByLabel("Tên người nhận").fill(name);
  await page.getByLabel("SĐT", { exact: true }).fill("0978123456");
  await pickAddressAdmin(page);
  await page.getByLabel("Địa chỉ", { exact: true }).fill("No. 12, Pyay Road");
  const variant = page.getByRole("combobox", { name: "SKU / Phân loại", exact: true });
  const option = variant.locator("option", { hasText: "SV-SUN-50 — Sunscreen SPF50 PA++++ (50ml)" });
  await variant.selectOption((await option.getAttribute("value"))!);
  await page.getByRole("button", { name: "Tạo đơn", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/(?!new$)[^/]+$/);
  const code = (await page.getByRole("heading", { level: 1 }).textContent())!.split(" ").pop()!;
  await page.getByRole("button", { name: "Xác nhận đơn", exact: true }).click();
  await expect(page.getByTestId("order-status")).toContainText("Chuẩn bị giao");
  await page.getByLabel("Đơn vị vận chuyển", { exact: true }).fill("VTP");
  await page.getByLabel("Mã vận đơn", { exact: true }).fill(trackingNo);
  await page.getByRole("button", { name: "Đã bàn giao vận chuyển", exact: true }).click();
  await expect(page.getByTestId("order-status")).toContainText("Đang giao");
  if (complete) {
    await page.getByRole("button", { name: "Giao thành công · Đã thu tiền", exact: true }).click();
    await expect(page.getByTestId("order-status")).toContainText("Đã thu hộ — chờ tiền về");
  }
  return code;
}

test("đề xuất #4: đối soát COD từ file VTP — ghép mã vận đơn, báo dòng lỗi, hoàn tất đơn đang giao", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "admin@glow.local");
  const stamp = String(Date.now()).slice(-9);
  const [ta, tb] = [`35${stamp}1`, `35${stamp}2`];
  const a = await codOrder(page, "Statement COD A", ta, true);
  const b = await codOrder(page, "Statement COD B", tb, false);
  const [totalA, totalB] = await Promise.all([orderTotal(a), orderTotal(b)]);
  const file = miniXlsx([
    VTP_STATEMENT_HEADER,
    vtpStatementRow(ta, totalA, totalA - 1000),
    vtpStatementRow(tb, totalB),
    vtpStatementRow(`35${stamp}9`, 50000),
  ]);

  await page.goto("/admin/orders/cod");
  const box = page.getByTestId("cod-statement");
  await box.locator("summary").click();
  await box.getByLabel("File đối soát VTP", { exact: true }).setInputFiles({ name: "vtp.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: file });
  await box.getByRole("button", { name: "Kiểm tra file", exact: true }).click();
  const rows = box.getByTestId("cod-statement-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-status", "ready");
  await expect(rows.nth(1)).toHaveAttribute("data-status", "complete");
  await expect(rows.nth(2)).toHaveAttribute("data-status", "notFound");
  await expect(rows.nth(2)).toContainText("Không tìm thấy đơn");
  await expect(box.getByTestId("cod-statement-summary")).toContainText("sẵn sàng đối soát 2 đơn");
  await expect(box.getByLabel("Mã bảng đối soát", { exact: true })).toHaveValue("VTP CUS0000 16/11/2026");
  await page.screenshot({ path: "test-results/screens/cod-statement.png", fullPage: true });

  page.once("dialog", (d) => d.accept());
  await box.getByRole("button", { name: "Xác nhận đối soát các đơn đã chọn", exact: true }).click();
  await expect(box.getByTestId("cod-statement-done")).toContainText("Đã đối soát 2 đơn");
  await expect(box.getByTestId("cod-statement-done")).toContainText("hoàn tất 1 đơn đang giao");
  await expect(rows.nth(0)).toHaveAttribute("data-status", "remitted");

  await page.goto("/admin/orders?q=" + b);
  await expect(page.getByText("Hoàn tất").filter({ visible: true }).first()).toBeVisible();
});

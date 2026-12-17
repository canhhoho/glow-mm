import { expect, test } from "@playwright/test";
import { login } from "./helpers";
import { createReceiptDraft, RECEIPT_SKUS } from "./receipt-fixture";

// P26 (16/12/2026): phiếu nhập đã ghi sổ → "Đảo phiếu nhập" (phiếu điều chỉnh trừ đúng SL) + nháp nhập lại.
// Tồn của SKU mẫu về như cũ: +2 (ghi sổ) rồi −2 (đảo); nháp nhập lại bị huỷ cuối test.
test("đảo phiếu nhập đã ghi sổ → phiếu điều chỉnh liên kết hai chiều + mở nháp nhập lại", async ({ page }) => {
  test.setTimeout(90_000);
  const tag = String(Date.now());
  const doc = await createReceiptDraft(tag, [{ sku: RECEIPT_SKUS.b, lot: "RV", qty: 2, stockType: "SELLABLE", expiry: "NONE", vnd: 70000 }]);
  await login(page, "admin@glow.local");
  await page.goto(`/admin/inventory/documents/${doc.id}`);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).click();
  await expect(page.locator("span").filter({ hasText: /^Đã ghi sổ$/ }).filter({ visible: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/dùng "Đảo phiếu nhập" bên dưới/)).toBeVisible();

  const box = page.getByTestId("reverse-receipt");
  await box.locator("summary").click();
  await box.getByLabel("Lý do đảo (bắt buộc)").fill("E2E nhập sai số lượng");
  await expect(box.getByLabel(/Tạo phiếu nhập nháp chép các dòng cũ/)).toBeChecked();
  page.once("dialog", (d) => d.accept());
  await box.getByRole("button", { name: "Đảo phiếu nhập" }).click();
  // Mở trang sửa nháp nhập lại (cùng lô / SL / giá).
  await expect(page).toHaveURL(/\/admin\/inventory\/documents\/[^/]+\/edit$/, { timeout: 30_000 });
  const redoId = page.url().split("/").at(-2)!;

  await page.goto(`/admin/inventory/documents/${doc.id}`);
  const reversedBy = page.getByTestId("reversed-by");
  await expect(reversedBy).toBeVisible();
  await expect(page.getByTestId("reverse-receipt")).toHaveCount(0);
  await reversedBy.getByRole("link").click();
  await expect(page.getByTestId("reversal-of")).toContainText(doc.code);
  await page.screenshot({ path: "test-results/screens/receipt-reversal.png", fullPage: true });

  // Dọn: huỷ nháp nhập lại.
  await page.goto(`/admin/inventory/documents/${redoId}`);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Huỷ phiếu", exact: true }).click();
  await expect(page.getByText("Đã huỷ").filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
});

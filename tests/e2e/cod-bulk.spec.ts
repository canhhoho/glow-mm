import { expect, test, type Page } from "@playwright/test";
import { login, pickAddressAdmin } from "./helpers";

/** Đơn COD tạo tay → xác nhận → bàn giao → giao thành công (đã thu COD, chờ tiền về). Trả mã đơn. */
async function completedCodOrder(page: Page, name: string) {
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
  await page.getByRole("button", { name: "Đã bàn giao vận chuyển", exact: true }).click();
  await expect(page.getByTestId("order-status")).toContainText("Đang giao");
  await page.getByRole("button", { name: "Giao thành công · Đã thu tiền", exact: true }).click();
  await expect(page.getByTestId("order-status")).toContainText("Đã thu hộ — chờ tiền về");
  return code;
}

test("P26 Đợt 3: đối soát COD nhiều đơn cùng một bảng đối soát", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "admin@glow.local");
  const a = await completedCodOrder(page, "Bulk COD A");
  const b = await completedCodOrder(page, "Bulk COD B");

  await page.goto("/admin/orders/cod");
  const bulk = page.getByTestId("cod-bulk");
  await bulk.locator("summary").click();
  await bulk.getByLabel(`Chọn đơn ${a}`, { exact: true }).check();
  await bulk.getByLabel(`Chọn đơn ${b}`, { exact: true }).check();
  await bulk.getByLabel(`Phí hãng khấu trừ đơn ${a}`, { exact: true }).fill("500");
  await bulk.getByLabel("Mã giao dịch / bảng đối soát", { exact: true }).fill(`BULK-${Date.now()}`);
  await expect(bulk.getByTestId("cod-bulk-total")).toContainText("2 đơn");
  await page.screenshot({ path: "test-results/screens/cod-bulk.png", fullPage: true });
  page.once("dialog", (d) => d.accept());
  await bulk.getByRole("button", { name: "Xác nhận tiền về cho 2 đơn", exact: true }).click();
  await expect(page.getByRole("link", { name: a, exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: b, exact: true })).toHaveCount(0);

  await page.goto("/admin/orders?q=" + a);
  await expect(page.getByText("Đã thanh toán").filter({ visible: true }).first()).toBeVisible();
});

import { expect, test } from "@playwright/test";
import { login, pickCreateWarehouse, solidPng, variantSkus } from "./helpers";

test("P26 Đợt 3: nhập ảnh hàng loạt — tên file = SKU, xem trước khớp SP, tải lên theo thứ tự", async ({ page }) => {
  test.setTimeout(120_000);
  const tag = Date.now();
  await login(page, "admin@glow.local");
  await page.goto("/admin/products/new");
  const form = page.getByTestId("product-create-form");
  await form.getByRole("textbox", { name: "Tên sản phẩm", exact: true }).fill(`Ảnh hàng loạt E2E ${tag}`);
  await form.getByRole("combobox", { name: "Thương hiệu", exact: true }).fill(`E2E Brand ${tag}`);
  await form.getByRole("combobox", { name: "Danh mục", exact: true }).selectOption({ index: 1 });
  await pickCreateWarehouse(form);
  await form.getByRole("button", { name: "Tạo sản phẩm", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/products\/[^/?]+\?created=1$/);
  const productId = new URL(page.url()).pathname.split("/").pop()!;
  const [sku] = await variantSkus(page);

  await page.goto("/admin/products/images");
  await page.getByLabel("Chọn ảnh").setInputFiles([
    { name: `${sku.toLowerCase()}_2.png`, mimeType: "image/png", buffer: solidPng(40) },
    { name: `${sku}.png`, mimeType: "image/png", buffer: solidPng(48) },
    { name: "khong-co-sku-nay.png", mimeType: "image/png", buffer: solidPng(32) },
  ]);
  await expect(page.getByTestId("bulk-images-summary")).toContainText("3 file · 2 khớp SKU · 1 sản phẩm · sẽ tải 2 ảnh");
  await expect(page.getByText("1 file không khớp SKU nào")).toBeVisible();
  const row = page.getByTestId("bulk-images-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`${sku}.png, ${sku.toLowerCase()}_2.png`);
  await page.screenshot({ path: "test-results/screens/bulk-images.png", fullPage: true });
  await page.getByRole("button", { name: "Tải 2 ảnh lên" }).click();
  await expect(page.getByTestId("bulk-images-result")).toContainText("Đã thêm 2 ảnh cho 1 sản phẩm");

  await page.goto(`/admin/products/${productId}?tab=info`);
  await expect(page.getByTestId("product-image")).toHaveCount(2);
});

import { expect, test } from "@playwright/test";
import { login, openAdminNav } from "./helpers";

test("P26 Đợt 3: trang Tag — thêm, sửa tên, xoá", async ({ page }) => {
  const en = `E2E tag ${Date.now().toString(36)}`;
  await login(page, "admin@glow.local");
  await page.goto("/admin/tags");
  await expect(page.getByRole("heading", { level: 1, name: "Tag" })).toBeVisible();
  // Tag mẫu của seed nằm đúng nhóm.
  await expect(page.getByTestId("tags-SKIN_TYPE").getByTestId("tag-row").first()).toBeVisible();

  const create = page.getByTestId("tag-create");
  await create.getByLabel("Nhóm").selectOption("CONCERN");
  await create.getByLabel("Tên tiếng Myanmar").fill("အမဲစက်");
  await create.getByLabel("Tên tiếng Anh").fill(en);
  await create.getByLabel("Tên tiếng Việt (không bắt buộc)").fill("Thâm nám E2E");
  await create.getByRole("button", { name: "Thêm tag" }).click();
  const row = page.getByTestId("tags-CONCERN").getByTestId("tag-row").filter({ hasText: en });
  await expect(row.getByTestId("tag-name")).toHaveText("Thâm nám E2E");

  await row.locator("summary").click();
  await row.getByLabel("Tên tiếng Việt (không bắt buộc)").fill("Đốm nâu E2E");
  await row.getByRole("button", { name: "Lưu tên" }).click();
  await expect(row.getByTestId("tag-name")).toHaveText("Đốm nâu E2E");
  await page.screenshot({ path: "test-results/screens/admin-tags.png", fullPage: true });

  page.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: "Xoá tag" }).click();
  await expect(page.getByTestId("tag-row").filter({ hasText: en })).toHaveCount(0);

  // Mục menu Sản phẩm › Tag.
  await openAdminNav(page);
  await expect(page.getByRole("link", { name: "Tag", exact: true })).toBeVisible();
});

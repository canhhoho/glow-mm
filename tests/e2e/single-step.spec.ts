import { expect, test } from "@playwright/test";
import pg from "pg";
import { login, openProductEdit, pickCreateWarehouse, setPrices } from "./helpers";

async function db<T>(fn: (c: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

// Đề xuất #1 + #2 (17/12/2026). E2E chạy tuần tự (workers: 1) nên bật/tắt cài đặt chung trong một test là an toàn; luôn trả lại.
test("tắt duyệt hai bước: giá muốn bán ở tab Giá → Đăng bán một bước → sửa tên / giá áp dụng ngay (đổi ≥ 20% hỏi lại)", async ({ page }) => {
  test.setTimeout(180_000);
  const tag = Date.now();
  const name = `Một bước E2E ${tag}`;
  await login(page, "admin@glow.local");
  await page.goto("/admin/settings");
  await page.getByRole("checkbox", { name: "Duyệt hai bước khi sửa sản phẩm (gửi duyệt → duyệt)" }).uncheck();
  await page.getByRole("button", { name: "Lưu cài đặt" }).click();
  await expect(page.getByText("Đã lưu").first()).toBeVisible();
  try {
    await page.goto("/admin/products/new");
    const form = page.getByTestId("product-create-form");
    await form.getByRole("textbox", { name: "Tên sản phẩm", exact: true }).fill(name);
    await form.getByRole("combobox", { name: "Thương hiệu", exact: true }).fill(`E2E Brand ${tag}`);
    await form.getByRole("combobox", { name: "Danh mục", exact: true }).selectOption({ index: 1 });
    await pickCreateWarehouse(form);
    await form.getByRole("button", { name: "Tạo sản phẩm", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/products\/[^/?]+\?created=1$/);
    const productId = new URL(page.url()).pathname.split("/").pop()!;

    // Giá đặt thẳng (SP chưa duyệt → giá live) để SP đủ điều kiện nhưng CHƯA duyệt.
    await setPrices(page, [30000]);
    // #1: một nút "Đăng bán" thay Gửi duyệt + Duyệt & Đăng.
    await page.goto(`/admin/products/${productId}`);
    const check = page.getByTestId("launch-check");
    await expect(check.getByRole("button", { name: "Gửi duyệt", exact: true })).toHaveCount(0);
    page.once("dialog", (d) => d.accept());
    await check.getByRole("button", { name: "Đăng bán", exact: true }).click();
    await expect(page.getByTestId("step-publish-block")).toContainText("Đang hiển thị trên web.", { timeout: 20_000 });

    // Sửa tên SP đang bán: chỉ còn nút "Lưu", áp dụng ngay (không còn bản đang sửa).
    await openProductEdit(page);
    await expect(page.getByTestId("save-submit")).toHaveCount(0);
    await expect(page.getByTestId("save-approve")).toHaveCount(0);
    await page.getByRole("textbox", { name: "Tên sản phẩm", exact: true }).fill(`${name} mới`);
    await page.getByRole("button", { name: "Lưu", exact: true }).click();
    await expect(page).toHaveURL(/saved=1/);
    const after = await db(async (c) => {
      const p = await c.query(`SELECT "approvalStatus", published FROM "Product" WHERE id = $1`, [productId]);
      const cr = await c.query(`SELECT 1 FROM "ProductChangeRequest" WHERE "productId" = $1`, [productId]);
      const n = await c.query(`SELECT name FROM "ProductTranslation" WHERE "productId" = $1 AND name LIKE $2`, [productId, `%${tag} mới`]);
      return { status: p.rows[0].approvalStatus, published: p.rows[0].published, staged: cr.rowCount, renamed: n.rowCount };
    });
    expect(after).toEqual({ status: "APPROVED", published: true, staged: 0, renamed: expect.any(Number) });
    expect(after.renamed).toBeGreaterThan(0);

    // #2 + #1: đặt giá ngay trong tab Giá, gõ giá muốn bán 40.000 (từ 30.000, ≥ 20%) → lãi tự điền, hỏi lại, giá live đổi ngay.
    await page.goto(`/admin/products/${productId}?tab=price`);
    const inline = page.getByTestId("inline-pricing");
    await expect(inline.getByTestId("single-step-note")).toBeVisible();
    const row2 = inline.getByTestId("manual-row").first();
    await row2.getByRole("button", { name: /^Sửa giá/ }).click();
    await row2.getByRole("spinbutton", { name: /^Giá mua/ }).fill("100000");
    await row2.getByRole("spinbutton", { name: /^Vận chuyển/ }).fill("800");
    await row2.getByRole("spinbutton", { name: /^CTV/ }).fill("2000");
    await row2.getByTestId("manual-target").fill("40000");
    await expect(row2.getByRole("spinbutton", { name: /^Lãi/ })).not.toHaveValue("");
    await page.screenshot({ path: "test-results/screens/single-step-price.png", fullPage: true });
    await expect(row2.getByTestId("manual-final")).toHaveText("40,000");
    let asked = "";
    page.once("dialog", (d) => {
      asked = d.message();
      void d.accept();
    });
    await page.getByTestId("inline-pricing").getByRole("button", { name: /^Lưu giá/ }).click();
    await expect.poll(() => asked).toContain("20%");
    await expect
      .poll(() => db(async (c) => (await c.query(`SELECT max("priceMmk") AS p FROM "Variant" WHERE "productId" = $1`, [productId])).rows[0].p), { timeout: 20_000 })
      .toBe(40000);
  } finally {
    // Trả về giá trị seed (bật hai bước) — không xoá dòng: mặc định code là tắt (18/12/2026).
    await db((c) => c.query(`INSERT INTO "Setting" (key, value, "updatedAt") VALUES ('catalog.twoStepApproval', 'true'::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb, "updatedAt" = now()`));
  }
});

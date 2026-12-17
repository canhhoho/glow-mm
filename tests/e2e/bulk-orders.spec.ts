import { expect, test, type Page } from "@playwright/test";
import { login, pickAddressAdmin } from "./helpers";

const VARIANT = "SV-SUN-50 — Sunscreen SPF50 PA++++ (50ml)";

async function newCodOrder(page: Page, phone: string, name: string) {
  await page.goto(`/admin/orders/new?phone=${encodeURIComponent(phone)}`);
  await page.getByLabel("Tên người nhận").fill(name);
  await pickAddressAdmin(page);
  await page.getByLabel("Địa chỉ").fill("No. 5, Insein Rd");
  const option = page.getByLabel("SKU / Phân loại").locator("option", { hasText: VARIANT });
  await page.getByLabel("SKU / Phân loại").selectOption((await option.getAttribute("value"))!);
  await page.getByLabel("SL", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Tạo đơn" }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/(?!new$)[^/?]+$/);
  await expect(page.getByTestId("order-status")).toContainText("Chờ xác nhận");
  return (await page.getByRole("heading", { level: 1 }).textContent())!.split(" ").pop()!;
}

test("DT: chọn nhiều đơn → xác nhận COD hàng loạt → in phiếu lấy hàng + nhãn", async ({ page }) => {
  test.setTimeout(120_000);
  const phone = `0978${String(Date.now()).slice(-6)}`;
  await login(page, "admin@glow.local");
  const codes = [await newCodOrder(page, phone, "Bulk A"), await newCodOrder(page, phone, "Bulk B")];

  await page.goto(`/admin/orders?q=${phone}`);
  const bar = page.getByTestId("bulk-bar");
  for (const code of codes) await page.getByLabel(`Chọn đơn ${code}`).check();
  await expect(bar.getByTestId("bulk-count")).toHaveText("Đã chọn 2 đơn");

  // Phiếu lấy hàng gộp: 2 đơn × 1 = 2 món cùng SKU.
  // Đề xuất #5: một lần in = phiếu lấy hàng + nhãn ship ở cuối.
  const [pick] = await Promise.all([page.waitForEvent("popup"), bar.getByRole("button", { name: "In phiếu soạn + nhãn" }).click()]);
  await expect(pick.getByRole("heading", { name: "Phiếu lấy hàng" })).toBeVisible();
  await expect(pick.getByTestId("pick-line").filter({ hasText: "SV-SUN-50" })).toContainText(`${codes[0]}×1`);
  await expect(pick.getByTestId("pick-labels").getByTestId("order-label")).toHaveCount(2);
  await pick.getByRole("link", { name: "Chỉ in phiếu (bỏ nhãn)" }).click();
  await expect(pick.getByTestId("pick-labels")).toHaveCount(0);
  await pick.screenshot({ path: "test-results/screens/pick-list.png", fullPage: true });
  await pick.close();
  const [labels] = await Promise.all([page.waitForEvent("popup"), bar.getByRole("button", { name: "In nhãn" }).click()]);
  await expect(labels.getByTestId("order-label")).toHaveCount(2);
  await labels.close();

  page.once("dialog", (d) => d.accept());
  await bar.getByRole("button", { name: "Xác nhận đơn COD" }).click();
  await expect(bar.getByTestId("bulk-result")).toContainText("Đã xử lý 2/2 đơn.");
  await expect(bar.getByTestId("bulk-count")).toHaveText("Đã chọn 0 đơn");
  await page.screenshot({ path: "test-results/screens/bulk-orders.png", fullPage: true });

  // Đề xuất #5: hàng việc "Cần soạn & in" (Tổng quan → ?task=pick): có hướng dẫn, không còn nút xác nhận COD.
  await page.goto("/admin");
  await expect(page.getByTestId("todo-pick")).toHaveAttribute("href", "/admin/orders?task=pick");
  await page.goto(`/admin/orders?task=pick&q=${phone}`);
  await expect(page.getByTestId("order-task-hint")).toContainText("Cần soạn & in");
  await expect(bar.getByRole("button", { name: "Xác nhận đơn COD" })).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/order-task-pick.png", fullPage: true });

  // D3-lite: đơn đã xác nhận → phiếu lấy hàng có lô FEFO; "Chốt lô & In" lưu phiếu soạn.
  for (const code of codes) await page.getByLabel(`Chọn đơn ${code}`).check();
  const [slip] = await Promise.all([page.waitForEvent("popup"), bar.getByRole("button", { name: "In phiếu soạn + nhãn" }).click()]);
  await expect(slip.getByTestId("pick-line").filter({ hasText: codes[0] }).getByTestId("pick-lot")).not.toHaveText("—");
  await slip.evaluate(() => {
    window.print = () => {};
  });
  await slip.getByRole("button", { name: "Chốt lô & In" }).click();
  await expect(slip.getByRole("status")).toHaveText("Đã chốt lô cho 2 đơn");
  await expect(slip.getByTestId("pick-plan").first()).toContainText("Đã chốt lô lúc");
  await slip.screenshot({ path: "test-results/screens/pick-slip.png", fullPage: true });
  await slip.close();
  const details = await page.context().newPage();
  await details.goto((await page.getByRole("link", { name: codes[0], exact: true }).getAttribute("href"))!);
  await expect(details.getByTestId("order-pick")).toContainText("Đã chốt lô lúc");
  await expect(details.getByTestId("order-pick")).toContainText("SV-SUN-50");
  await details.close();
  for (const code of codes) await page.getByLabel(`Chọn đơn ${code}`).uncheck();

  // Đã xác nhận rồi → chạy lại báo lỗi từng đơn, không đổi gì (danh sách thường — hàng việc "pick" không có nút này).
  await page.goto(`/admin/orders?q=${phone}`);
  for (const code of codes) await page.getByLabel(`Chọn đơn ${code}`).check();
  page.once("dialog", (d) => d.accept());
  await bar.getByRole("button", { name: "Xác nhận đơn COD" }).click();
  await expect(bar.getByTestId("bulk-result")).toContainText("Đã xử lý 0/2 đơn.");

  // Nhả hàng để lần chạy sau vẫn còn tồn.
  for (const code of codes) {
    await page.goto(`/admin/orders?q=${code}`);
    await page.getByRole("link", { name: code }).click();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Huỷ đơn" }).click();
    await expect(page.getByTestId("order-status")).toContainText("Đã huỷ");
  }
});

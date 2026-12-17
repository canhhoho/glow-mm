import { expect, test, type Page } from "@playwright/test";
import { login, pickAddressAdmin } from "./helpers";

// P26 Đợt 2: sửa thông tin giao nhận, SĐT bấm gọi, nhập mã vận đơn hàng loạt, hoàn tiền đơn đã thu rồi huỷ.
const VARIANT = "SV-SUN-50 — Sunscreen SPF50 PA++++ (50ml)";

async function newOrder(page: Page, phone: string, name: string, method: "COD" | "BANK_TRANSFER" = "COD") {
  await page.goto(`/admin/orders/new?phone=${encodeURIComponent(phone)}`);
  await page.getByLabel("Tên người nhận").fill(name);
  await page.getByLabel("Phương thức thanh toán").selectOption(method);
  await pickAddressAdmin(page);
  await page.getByLabel("Địa chỉ").fill("No. 7, Ops Rd");
  const option = page.getByLabel("SKU / Phân loại").locator("option", { hasText: VARIANT });
  await page.getByLabel("SKU / Phân loại").selectOption((await option.getAttribute("value"))!);
  await page.getByLabel("SL", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Tạo đơn" }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/(?!new$)[^/?]+$/);
  return { url: page.url(), code: (await page.getByRole("heading", { level: 1 }).textContent())!.split(" ").pop()! };
}

test("sửa giao nhận trước bàn giao → nhập mã vận đơn hàng loạt (bàn giao) → SĐT bấm gọi", async ({ page }) => {
  test.setTimeout(120_000);
  const phone = `0978${String(Date.now()).slice(-6)}`;
  await login(page, "admin@glow.local");
  const order = await newOrder(page, phone, "Ops Khach");
  await expect(page.getByTestId("order-phone")).toHaveAttribute("href", `tel:${phone}`);

  // Sửa thông tin giao nhận (đơn chưa bàn giao).
  const edit = page.getByTestId("order-recipient-edit");
  await edit.locator("summary").click();
  await edit.getByLabel("Tên người nhận").fill("Ops Khach Moi");
  await edit.getByLabel("Ghi chú").fill("Gọi trước 30 phút");
  await edit.screenshot({ path: "test-results/screens/order-recipient-edit.png" });
  await edit.getByRole("button", { name: "Lưu thông tin giao nhận" }).click();
  await expect(edit.getByText("Đã lưu thông tin giao nhận")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Ops Khach Moi").first()).toBeVisible();
  await expect(page.getByTestId("order-history")).toContainText("Sửa thông tin giao nhận");

  await page.getByRole("button", { name: "Xác nhận đơn" }).click();
  await expect(page.getByTestId("order-status")).toContainText("Chuẩn bị giao");

  // Nhập mã vận đơn hàng loạt: Kiểm tra (không đổi gì) → Áp dụng (bàn giao + gán mã).
  const tracking = `VTP${Date.now()}`;
  await page.goto("/admin/orders");
  await page.getByRole("link", { name: "Nhập mã vận đơn" }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/tracking$/);
  await page.getByLabel("Mã đơn và mã vận đơn").fill(`${order.code}\t${tracking}\nOD-KHONG-CO VTP1`);
  await page.getByRole("button", { name: "Kiểm tra" }).click();
  const row = page.getByTestId("tracking-row").filter({ hasText: order.code });
  await expect(row).toContainText("Bàn giao + gán mã (xuất kho)");
  await expect(page.getByTestId("tracking-row").filter({ hasText: "OD-KHONG-CO" })).toContainText("Không tìm thấy đơn");
  await page.screenshot({ path: "test-results/screens/tracking-import.png", fullPage: true });
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Áp dụng 1 đơn" }).click();
  await expect(page.getByTestId("tracking-result")).toContainText("Đã xử lý 1/1 đơn");
  await expect(row).toContainText("đã bàn giao + gán mã");

  await page.goto(order.url);
  await expect(page.getByTestId("order-status")).toContainText("Đang giao");
  await expect(page.getByTestId("order-deliveries")).toContainText(tracking);
  await expect(page.getByTestId("order-recipient-edit")).toHaveCount(0);
});

test("đơn chuyển khoản đã nhận tiền rồi huỷ → cần hoàn tiền → ghi nhận đã hoàn", async ({ page }) => {
  test.setTimeout(90_000);
  const phone = `0979${String(Date.now()).slice(-6)}`;
  await login(page, "admin@glow.local");
  const order = await newOrder(page, phone, "Refund Khach", "BANK_TRANSFER");
  await page.getByRole("button", { name: "Đã nhận tiền", exact: true }).click();
  await expect(page.getByTestId("order-status")).toContainText("Chuẩn bị giao");
  await expect(page.getByTestId("cancel-refund-hint")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Huỷ đơn" }).click();
  await expect(page.getByTestId("order-status")).toContainText("Đã huỷ");
  await expect(page.getByTestId("order-status")).toContainText("Cần hoàn tiền");

  await page.goto(`/admin/orders?refund=1&q=${order.code}`);
  await expect(page.getByRole("link", { name: order.code })).toBeVisible();

  await page.goto(order.url);
  const refund = page.getByTestId("order-refund");
  await refund.getByLabel("Ghi chú (kênh, mã giao dịch)").fill("KBZPay E2E");
  page.once("dialog", (d) => d.accept());
  await refund.getByRole("button", { name: "Ghi nhận đã hoàn tiền" }).click();
  // Lưu xong form được thay bằng dòng kết quả.
  await expect(refund).toContainText("Đã hoàn");
  await page.screenshot({ path: "test-results/screens/order-refund.png", fullPage: true });
  await page.reload();
  await expect(page.getByTestId("order-refund")).toContainText("KBZPay E2E");
  await expect(page.getByTestId("order-status")).not.toContainText("Cần hoàn tiền");
});

import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogImport } from "@/components/admin/catalog-import";
import type { CatalogImportState } from "@/server/catalog/actions";
import type { ImportRowView } from "@/server/catalog/catalog-import";
import { fmtInt } from "@/lib/format";
import messages from "../../messages/admin.vi.json";

const actionState = vi.hoisted(() => ({ state: undefined as CatalogImportState, pending: false }));
vi.mock("@/server/catalog/actions", () => ({ catalogImportAction: vi.fn() }));
vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useActionState: () => [actionState.state, async () => {}, actionState.pending],
}));

function render(over: ComponentProps<typeof CatalogImport> = {}) {
  const props: ComponentProps<typeof NextIntlClientProvider> = {
    locale: "vi", timeZone: "UTC", messages, children: createElement(CatalogImport, over),
  };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
}

function confirmButton(html: string) {
  return [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]).find((button) => button.includes(messages.CatalogImport.confirm));
}

beforeEach(() => {
  actionState.pending = false;
  actionState.state = { preview: {
    input: { csv: "name_en,brand,category\nCream,Brand,skincare", standardLabel: "Tiêu chuẩn" },
    errors: [], warnings: [], rows: [], general: [],
    counts: { createdProducts: 1, updatedProducts: 0, unchangedProducts: 0, plannedQty: 0, purchasePrices: 0, prices: 0 },
    rowCounts: { create: 1, update: 0, same: 0, error: 0 },
  } };
});

describe("Xác nhận nhập Excel", () => {
  it("vẫn hiện nút khi file có lỗi, khoá nút và giải thích cách sửa", () => {
    const preview = actionState.state!.preview!;
    preview.errors = ["Dòng 7: chưa điền giá mua"];
    preview.rows = [row({ action: "error", issues: [{ level: "error", text: "chưa điền giá mua" }] })];
    preview.rowCounts = { create: 0, update: 0, same: 0, error: 1 };
    const html = render();
    const button = confirmButton(html);
    expect(button).toBeDefined();
    expect(button).toContain('disabled=""');
    expect(button).toContain('aria-describedby="catalog-import-confirm-help"');
    expect(html).toContain(messages.CatalogImport.confirmBlocked);
    expect(html).toContain("chưa điền giá mua");
  });

  it("file hợp lệ: nút sau bảng và gửi đúng bước xác nhận", () => {
    const html = render();
    const button = confirmButton(html);
    expect(button).toBeDefined();
    expect(button).not.toContain('disabled=""');
    expect(html.indexOf(button!)).toBeGreaterThan(html.indexOf("<table"));
    expect(html).toContain('name="step" value="confirm"');
    expect(html).toContain('name="payload"');
  });

  it("cảnh báo không chặn xác nhận, đang xử lý thì khoá nút", () => {
    actionState.state!.preview!.warnings = ["Chưa biết hạn sử dụng"];
    expect(confirmButton(render())).not.toContain('disabled=""');
    actionState.pending = true;
    expect(confirmButton(render())).toContain('disabled=""');
  });

  it("chưa có xem trước thì chưa cho xác nhận", () => {
    actionState.state = undefined;
    expect(confirmButton(render())).toBeUndefined();
  });
});

const row = (over: Partial<ImportRowView>): ImportRowView => ({
  line: 7, action: "create", name: "Cream", nameFromFile: true, brand: "Brand", category: "Skincare",
  sku: "CREAM-1", skuAuto: true, label: "", labelFromFile: false, weight: null, weightFromFile: false,
  changes: [], planned: null, purchase: null, price: null, commission: null, issues: [], ...over,
});

describe("Bảng xem trước nhập Excel", () => {
  it("dòng lỗi vẫn có trong bảng, lỗi hiện ngay trên dòng", () => {
    const preview = actionState.state!.preview!;
    preview.errors = ["Dòng 8: Chưa điền danh mục"];
    preview.rows = [row({}), row({ line: 8, action: "error", issues: [{ level: "error", text: "Chưa điền danh mục" }] })];
    preview.rowCounts = { create: 1, update: 0, same: 0, error: 1 };
    const html = render();
    expect(html).toContain('data-testid="catalog-import-row-8"');
    const line8 = html.slice(html.indexOf('data-testid="catalog-import-row-8"'));
    expect(line8).toContain(messages.CatalogImport.action.error);
    expect(line8).toContain("Chưa điền danh mục");
    expect(html).toContain(messages.CatalogImport.showErrors);
  });

  it("không có cột nhập kho; dòng phụ ghi SL dự kiến nhập + giá mua (Excel không tạo phiếu); ô trống ghi rõ tự sinh / tiêu chuẩn", () => {
    const preview = actionState.state!.preview!;
    preview.counts.plannedQty = 2;
    preview.counts.purchasePrices = 1;
    preview.rows = [
      row({
        planned: 5,
        purchase: { amount: 150000, currency: "VND", location: "TH" },
        issues: [{ level: "error", text: "Chưa điền giá mua" }, { level: "warning", text: "đã có sản phẩm cùng tên" }],
      }),
      row({ line: 8, planned: 0 }),
      row({ line: 9 }),
    ];
    preview.rows[0].action = "create";
    const html = render();
    expect(html).not.toContain("Nhập kho"); // không có cột nhập kho riêng
    // 19/11/2026: Số lượng = SL dự kiến nhập — không phiếu nhập; 0 vẫn ghi 0.
    expect(html).toContain(`Hồ sơ sản phẩm · giá mua ${fmtInt(150000)} VND (kho TH) · SL dự kiến nhập 5`);
    expect(html).toContain("Hồ sơ sản phẩm · SL dự kiến nhập 0");
    expect(html).toContain(messages.CatalogImport.rowProfile);
    expect(html).not.toContain("phiếu nhập nháp");
    expect(html).toContain("2 phân loại ghi SL dự kiến nhập · 1 dòng cập nhật giá mua");
    expect(html).toContain("Chưa điền giá mua");
    expect(html).toContain("đã có sản phẩm cùng tên");
    expect(html).toContain(messages.CatalogImport.autoSku);
    expect(html).toContain(messages.CatalogImport.standardLabel);
  });

  it("18/12/2026: cột Giá bán / Hoa hồng CTV — dòng phụ ghi giá, trường đổi dùng nhãn chung, có tóm tắt số phân loại đổi giá", () => {
    const preview = actionState.state!.preview!;
    preview.counts.prices = 1;
    preview.rows = [row({ action: "update", changes: ["price", "commission"], price: 25000, commission: 2000 })];
    const html = render();
    expect(html).toContain(`Hồ sơ sản phẩm · giá bán ${fmtInt(25000)} MMK · hoa hồng CTV ${fmtInt(2000)} MMK`);
    expect(html).toContain("đổi: Giá bán (MMK), Hoa hồng CTV (MMK/sp)");
    expect(html).toContain('data-testid="catalog-import-price-summary"');
  });

  it("ô Đăng bán luôn: chỉ hiện khi có quyền đăng + (duyệt luôn hoặc chế độ một bước), bật sẵn", () => {
    expect(render()).not.toContain('name="publishNow"');
    expect(render({ canPublish: true })).not.toContain('name="publishNow"'); // hai bước, không có quyền duyệt
    const twoStep = render({ canPublish: true, canApprove: true });
    expect(twoStep).toMatch(/name="publishNow"[^>]*checked=""/);
    const single = render({ canPublish: true, canApprove: true, singleStep: true });
    expect(single).toContain('data-testid="single-step-note"');
    expect(single).toContain(messages.BatchReview.publishNow);
  });

  it("dòng cập nhật ghi rõ trường đổi", () => {
    const preview = actionState.state!.preview!;
    preview.rows = [row({ action: "update", changes: ["name", "weight"] })];
    const html = render();
    // Nhãn trường đổi dùng chung ProductFields (cùng tên với form sửa / tiêu đề Excel).
    expect(html).toContain("đổi: Tên sản phẩm, Khối lượng (g)");
    expect(html).toContain(">Phân loại (dung tích/màu)</th>");
  });
});

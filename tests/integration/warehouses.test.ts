import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createDocument, postDocument } from "@/server/inventory/documents";
import { createWarehouse, setWarehouseActive, updateWarehouse } from "@/server/inventory/warehouses";
import { moveProductsToWarehouse, strandedStockSkus } from "@/server/catalog/product-delete";
import { saveProduct } from "@/server/catalog/products";
import { getProductForEdit } from "@/server/catalog/admin-queries";
import { createOrder } from "@/server/orders/orders";
import { transitionOrder } from "@/server/orders/transitions";
import { admin, avail, isoDay, orderInput, saleFixture, unpublishTestProducts, markApproved } from "./fixtures";

/** P24: hai kho bán — SP thuộc một kho; nhập, tồn bán, xuất đơn theo kho của SP. */

afterAll(unpublishTestProducts);

/** `mmk`: SP thuộc kho mua tại Myanmar → giá mua MMK (P24). */
const receive = (f: { userId: string }, toId: string, variantId: string, lotNo: string, qty: number, mmk = false) =>
  createDocument(
    { type: "RECEIVE", toId, lines: [{ variantId, lotNo, expiryDate: isoDay(400), ...(mmk ? { unitCostMmk: 9_000 } : { unitCostVnd: 50_000 }), qty }] },
    f.userId,
  );

describe("Kho của sản phẩm", () => {
  it("nhập / chuyển vào kho bán khác kho của SP bị chặn; kho đã ngừng không nhận phiếu", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    await expect(receive(f, f.chi.id, f.variantId, "X", 1)).rejects.toThrow(`SKU IT-${f.tag}: sản phẩm thuộc MM, không nhập vào CHI`);
    await expect(
      createDocument({ type: "TRANSFER", fromId: f.mm.id, toId: f.chi.id, lines: [{ variantId: f.variantId, qty: 1 }] }, f.userId),
    ).rejects.toThrow(/không nhập vào CHI/);
    // Kho không bán (VN) vẫn nhận bình thường.
    await expect(receive(f, f.vn.id, f.variantId, "V", 1)).resolves.toBeTruthy();

    await prisma.location.update({ where: { id: f.vn.id }, data: { active: false } });
    await expect(receive(f, f.vn.id, f.variantId, "V2", 1)).rejects.toThrow(/đã ngừng dùng/);
  });

  it("tồn bán chỉ tính ở kho của SP; đổi kho → chuyển hàng sang kho mới mới bán lại", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 4 }]);
    expect(await avail(f.variantId)).toBe(4);

    expect(await moveProductsToWarehouse([f.productId], f.chi.id, f.userId)).toBe(1);
    expect(await avail(f.variantId)).toBe(0); // hàng còn nằm ở kho cũ
    expect(await strandedStockSkus([f.productId])).toEqual([`IT-${f.tag}`]); // P26: nhắc tạo phiếu chuyển

    const tf = await createDocument(
      { type: "TRANSFER", fromId: f.mm.id, toId: f.chi.id, lines: [{ variantId: f.variantId, qty: 4 }] },
      f.userId,
    );
    await postDocument(tf.id, f.userId);
    expect(await avail(f.variantId)).toBe(4);
    expect(await strandedStockSkus([f.productId])).toEqual([]);
  });

  it("P26: SP đang giữ hàng cho đơn → không đổi kho được; huỷ đơn rồi đổi được", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 4 }]);
    const order = await createOrder(orderInput(f, 2), { userId: null });
    await expect(moveProductsToWarehouse([f.productId], f.chi.id, f.userId)).rejects.toThrow(new RegExp(`đang giữ hàng cho đơn.*IT-${f.tag} \\(${order.code}\\)`));
    expect((await prisma.product.findUniqueOrThrow({ where: { id: f.productId } })).stockLocationId).toBe(f.mm.id);
    await transitionOrder(order.id, "cancel", admin(f), { reason: "test" });
    expect(await moveProductsToWarehouse([f.productId], f.chi.id, f.userId)).toBe(1);
  });

  it("đơn có hàng của hai kho: bàn giao tạo một phiếu xuất cho mỗi kho", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 3 }]);
    const other = await saveProduct(
      {
        slug: `it-chi-${f.tag.toLowerCase()}`,
        brandId: f.brandId,
        categoryId: f.categoryId,
        stockLocationId: f.chi.id,
        my: { name: "ခရင်မ်" },
        en: { name: "Cream" },
        variants: [{ sku: `CHI-${f.tag}`, label: "30ml", priceMmk: 20_000 }],
      },
      f.userId,
    );
    await markApproved(other.id, { published: true });
    const chiVariant = await prisma.variant.findFirstOrThrow({ where: { productId: other.id } });
    await postDocument((await receive(f, f.chi.id, chiVariant.id, "C1", 2, true)).id, f.userId);

    const order = await createOrder(
      orderInput(f, 1, { items: [{ variantId: f.variantId, qty: 2 }, { variantId: chiVariant.id, qty: 1 }] }),
      { userId: null },
    );
    await transitionOrder(order.id, "confirmCod", admin(f));
    await transitionOrder(order.id, "ship", admin(f), { carrier: "VTP" });

    const issues = await prisma.stockDocument.findMany({ where: { orderId: order.id, type: "ISSUE" }, include: { lines: true } });
    expect(issues.map((d) => d.fromId).sort()).toEqual([f.mm.id, f.chi.id].sort());
    expect(issues.find((d) => d.fromId === f.chi.id)!.lines).toEqual([expect.objectContaining({ variantId: chiVariant.id, qty: 1 })]);
    expect(await avail(f.variantId)).toBe(1);
    expect(await avail(chiVariant.id)).toBe(1);
    // Giá vốn dòng đơn Kho Chi lấy thẳng từ giá MMK của lô (P24).
    const alloc = await prisma.orderAllocation.findFirstOrThrow({ where: { orderItem: { orderId: order.id, variantId: chiVariant.id } } });
    expect(alloc.unitLandedCostMmk).toBe(9_000);
  });

  it("thành phần combo phải cùng kho; đổi kho riêng một phía bị chặn", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 2 }]);
    const combo = await saveProduct(
      {
        slug: `it-combo-${f.tag.toLowerCase()}`,
        brandId: f.brandId,
        categoryId: f.categoryId,
        stockLocationId: f.mm.id,
        my: { name: "ဆက်" },
        en: { name: "Set" },
        variants: [{ sku: `SET-${f.tag}`, label: "Set", priceMmk: 1, isBundle: true, components: [{ componentId: f.variantId, qty: 1 }] }],
      },
      f.userId,
    );
    await expect(moveProductsToWarehouse([f.productId], f.chi.id, f.userId)).rejects.toThrow(/phải cùng kho/);
    expect(await moveProductsToWarehouse([f.productId, combo.id], f.chi.id, f.userId)).toBe(2);
  });

  /**
   * R3 (docs/ban-do-nghiep-vu-admin.md) — từ 16/11/2026 form SP không đổi kho nữa: `stockLocationId` gửi kèm khi sửa SP bị bỏ
   * qua; đổi kho chỉ qua chuyển kho hàng loạt (chặn combo / thành phần lệch kho bằng `assertBundleWarehouses`).
   */
  it("form SP không đổi kho; combo lấy kho của thành phần, thành phần chưa nhập hàng thì chưa tạo combo được", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 2 }]);
    const tag = f.tag.toLowerCase();
    const product = (slug: string, variants: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
      saveProduct({ slug, brandId: f.brandId, categoryId: f.categoryId, my: { name: "ဆက်" }, en: { name: slug }, variants, ...extra }, f.userId);
    const part = await product(`it-part-form-${tag}`, [{ sku: `PARTF-${f.tag}`, label: "50ml", priceMmk: 1 }], { stockLocationId: f.mm.id });
    const partVariant = await prisma.variant.findUniqueOrThrow({ where: { sku: `PARTF-${f.tag}` } });
    // Combo không gửi kho → lấy kho của thành phần.
    const combo = await product(`it-combo-form-${tag}`, [
      { sku: `SETF-${f.tag}`, label: "Set", priceMmk: 1, isBundle: true, components: [{ componentId: partVariant.id, qty: 1 }] },
    ]);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: combo.id } })).stockLocationId).toBe(f.mm.id);
    // Sửa SP gửi kho khác → bỏ qua, kho giữ nguyên.
    const partForm = (await getProductForEdit(part.id))!;
    await saveProduct({ ...partForm, stockLocationId: f.chi.id }, f.userId);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: part.id } })).stockLocationId).toBe(f.mm.id);
    await expect(moveProductsToWarehouse([part.id], f.chi.id, f.userId)).rejects.toThrow(/phải cùng kho/);
    // Thành phần chưa có kho (chưa nhập hàng) → chưa tạo combo được.
    const fresh = await product(`it-fresh-${tag}`, [{ sku: `FRESH-${f.tag}`, label: "50ml", priceMmk: 1 }]);
    expect(fresh.stockLocationId).toBeNull();
    const freshVariant = await prisma.variant.findUniqueOrThrow({ where: { sku: `FRESH-${f.tag}` } });
    await expect(
      product(`it-combo-fresh-${tag}`, [{ sku: `SETX-${f.tag}`, label: "Set", priceMmk: 1, isBundle: true, components: [{ componentId: freshVariant.id, qty: 1 }] }]),
    ).rejects.toThrow(/chưa nhập hàng/);
  });

  it("SP chưa có kho: nhập vào kho bán nào cũng được, ghi sổ thì gán kho; phiếu nháp kho khác bị chặn lúc ghi sổ", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const tag = f.tag.toLowerCase();
    const p = await saveProduct(
      { slug: `it-unplaced-${tag}`, brandId: f.brandId, categoryId: f.categoryId, my: { name: "ဆက်" }, en: { name: `Unplaced ${tag}` }, variants: [{ sku: `UNP-${f.tag}`, label: "50ml", priceMmk: 0 }] },
      f.userId,
    );
    expect(p.stockLocationId).toBeNull();
    const v = await prisma.variant.findUniqueOrThrow({ where: { sku: `UNP-${f.tag}` } });
    // Kho Chi (LOCAL_MMK) → giá mua MMK; nhập VND bị chặn vì loại tiền theo kho nhận.
    await expect(receive(f, f.chi.id, v.id, "A", 2)).rejects.toThrow(/MMK/);
    const toChi = await receive(f, f.chi.id, v.id, "A", 2, true);
    const toMm = await receive(f, f.mm.id, v.id, "B", 1);
    // Chưa ghi sổ → chưa có kho, chưa bán được.
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stockLocationId).toBeNull();
    expect((await avail(v.id)) ?? 0).toBe(0);
    await postDocument(toChi.id, f.userId);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stockLocationId).toBe(f.chi.id);
    expect(await avail(v.id)).toBe(2);
    await expect(postDocument(toMm.id, f.userId)).rejects.toThrow(/thuộc CHI, không nhập vào MM/);
    expect((await prisma.stockDocument.findUniqueOrThrow({ where: { id: toMm.id } })).status).toBe("DRAFT");
  });
});

describe("Quản lý kho", () => {
  it("tạo kho; không ngừng dùng được khi còn tồn / còn SP; ngừng được khi trống", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    await expect(setWarehouseActive({ id: f.mm.id, active: false }, f.userId)).rejects.toThrow(/còn tồn/);
    await expect(setWarehouseActive({ id: f.chi.id, active: true }, f.userId)).resolves.toBeTruthy();

    const code = `W${f.tag.slice(0, 6)}`;
    const loc = await createWarehouse({ kind: "sell", code, name: "Kho thử", pricingMode: "LOCAL_MMK" }, f.userId);
    expect(loc).toMatchObject({ sellable: true, type: "MM_STOCK", pricingMode: "LOCAL_MMK", active: true });
    await expect(createWarehouse({ kind: "sell", code, name: "Trùng", pricingMode: "VN_IMPORT" }, f.userId)).rejects.toThrow(/đã có/);
    // P1-B (H5): kho trống đổi được cách tính giá; kho đã có SP / đã có hàng thì không.
    expect(await updateWarehouse({ id: loc.id, name: "Kho thử", pricingMode: "VN_IMPORT" }, f.userId)).toMatchObject({ pricingMode: "VN_IMPORT" });
    await expect(updateWarehouse({ id: f.mm.id, name: f.mm.name, pricingMode: "LOCAL_MMK" }, f.userId)).rejects.toThrow(/không đổi được cách tính giá/);
    expect(await updateWarehouse({ id: f.mm.id, name: "Đổi tên vẫn được", pricingMode: "VN_IMPORT" }, f.userId)).toMatchObject({ name: "Đổi tên vẫn được" });
    const off = await setWarehouseActive({ id: loc.id, active: false }, f.userId);
    expect(off.active).toBe(false);
    await expect(moveProductsToWarehouse([f.productId], loc.id, f.userId)).rejects.toThrow(/ngừng dùng/);
  });
});

import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { getProductForEdit } from "@/server/catalog/admin-queries";
import { saveProduct } from "@/server/catalog/products";
import { approveNow } from "@/server/catalog/review";
import { createDocument, postDocument } from "@/server/inventory/documents";
import { makeFixture, unpublishTestProducts, type Fixture } from "./fixtures";

afterAll(unpublishTestProducts);

// Đề xuất #1 (17/12/2026): chế độ một bước (cài đặt catalog.twoStepApproval tắt) — `approveNow` = gửi + tự duyệt trong một lần.

async function readyFixture() {
  const f = await makeFixture();
  await prisma.product.update({ where: { id: f.productId }, data: { slug: `it-${f.tag.toLowerCase()}` } });
  await prisma.variant.update({ where: { id: f.variantId }, data: { weightGrams: 100 } });
  const doc = await createDocument({ type: "RECEIVE", toId: f.mm.id, lines: [{ variantId: f.variantId, lotNo: "A", expiryDate: "2029-12-31", unitCostVnd: 100_000, qty: 3 }] }, f.userId);
  await postDocument(doc.id, f.userId);
  return f;
}
const state = (f: Fixture) => prisma.product.findUniqueOrThrow({ where: { id: f.productId }, select: { approvalStatus: true, approvedAt: true, published: true } });
const enName = async (f: Fixture) => (await prisma.productTranslation.findUniqueOrThrow({ where: { productId_locale: { productId: f.productId, locale: "en" } } })).name;
const hasCr = async (f: Fixture) => !!(await prisma.productChangeRequest.findUnique({ where: { productId: f.productId } }));

describe("approveNow (chế độ một bước)", () => {
  it("SP mới: onlyChanges bỏ qua; publish → duyệt + đăng, ghi audit tự duyệt", async () => {
    const f = await readyFixture();
    expect(await approveNow([f.productId], f.userId, { publish: true, onlyChanges: true })).toEqual([]);
    expect(await state(f)).toMatchObject({ approvalStatus: "DRAFT", approvedAt: null, published: false });

    expect(await approveNow([f.productId], f.userId, { publish: true })).toMatchObject([{ ok: true }]);
    expect(await state(f)).toMatchObject({ approvalStatus: "APPROVED", published: true });
    expect(await prisma.auditLog.count({ where: { entityId: f.productId, action: { in: ["product.submit", "product.approve"] } } })).toBe(2);
  });

  it("SP đã duyệt: lưu tạo bản đang sửa → approveNow(onlyChanges) áp ngay cho khách, giữ trạng thái hiển thị", async () => {
    const f = await readyFixture();
    await approveNow([f.productId], f.userId, { publish: true });
    const form = (await getProductForEdit(f.productId))!;
    await saveProduct({ ...form, en: { ...form.en, name: "Một bước" } }, f.userId);
    expect(await hasCr(f)).toBe(true);
    expect(await enName(f)).not.toBe("Một bước");

    expect(await approveNow([f.productId], f.userId, { publish: false, onlyChanges: true })).toMatchObject([{ ok: true }]);
    expect(await hasCr(f)).toBe(false);
    expect(await enName(f)).toBe("Một bước");
    expect(await state(f)).toMatchObject({ approvalStatus: "APPROVED", published: true });
    // Không còn gì để áp → không làm gì.
    expect(await approveNow([f.productId], f.userId, { publish: false, onlyChanges: true })).toEqual([]);
  });

  it("SP còn lỗi mở bán → không áp, trả lỗi; bản đang sửa giữ nguyên", async () => {
    const f = await readyFixture();
    await approveNow([f.productId], f.userId, { publish: false });
    const form = (await getProductForEdit(f.productId))!;
    await saveProduct({ ...form, en: { ...form.en, name: "Thiếu giá" }, variants: form.variants.map((v) => ({ ...v, active: false })) }, f.userId);
    const [r] = await approveNow([f.productId], f.userId, { publish: false, onlyChanges: true });
    expect(r).toMatchObject({ ok: false });
    expect(await hasCr(f)).toBe(true);
  });
});

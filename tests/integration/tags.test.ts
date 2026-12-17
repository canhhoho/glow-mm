import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createTag, deleteTag, listTagsAdmin, updateTagNames } from "@/server/catalog/tags";
import { makeFixture } from "./fixtures";

/** P26 Đợt 3 — trang Tag: tạo / sửa tên / xoá; mã (slug) giữ nguyên khi đổi tên. */
describe("Tag (P26 Đợt 3)", () => {
  it("tạo tag: mã từ tên tiếng Anh, trùng mã trong nhóm → lỗi; tên Myanmar/Anh bắt buộc", async () => {
    const f = await makeFixture();
    const tag = await createTag({ kind: "CONCERN", my: "အမဲစက်", en: `Dark spot ${f.tag}`, vi: "Thâm nám" }, f.userId);
    expect(tag.slug).toBe(`dark-spot-${f.tag.toLowerCase()}`);
    await expect(createTag({ kind: "CONCERN", my: "x", en: `Dark spot ${f.tag}`, vi: "" }, f.userId)).rejects.toThrow(/Đã có tag/);
    // Cùng mã, nhóm khác → được.
    await createTag({ kind: "INGREDIENT", my: "x", en: `Dark spot ${f.tag}`, vi: "" }, f.userId);
    await expect(createTag({ kind: "CONCERN", my: "", en: "No my", vi: "" }, f.userId)).rejects.toThrow();
    await expect(createTag({ kind: "CONCERN", my: "x", en: "", vi: "" }, f.userId)).rejects.toThrow();
    const row = (await listTagsAdmin()).find((t) => t.id === tag.id)!;
    expect(row).toMatchObject({ kind: "CONCERN", products: 0, names: { my: "အမဲစက်", en: `Dark spot ${f.tag}`, vi: "Thâm nám" } });
    expect(await prisma.auditLog.count({ where: { action: "tag.create", entityId: tag.id } })).toBe(1);
  });

  it("sửa tên: thay bản dịch, giữ mã; bỏ tên tiếng Việt → xoá bản dịch vi", async () => {
    const f = await makeFixture();
    const tag = await createTag({ kind: "SKIN_TYPE", my: "a", en: `Combo ${f.tag}`, vi: "Hỗn hợp" }, f.userId);
    await updateTagNames({ id: tag.id, my: "b", en: "Combination skin", vi: "" }, f.userId);
    const t = await prisma.tag.findUniqueOrThrow({ where: { id: tag.id }, include: { translations: { orderBy: { locale: "asc" } } } });
    expect(t.slug).toBe(tag.slug);
    expect(t.translations.map((x) => [x.locale, x.name])).toEqual([["en", "Combination skin"], ["my", "b"]]);
  });

  it("xoá tag đang gắn SP: bỏ khỏi SP, SP còn nguyên; ghi audit số SP", async () => {
    const f = await makeFixture();
    const tag = await createTag({ kind: "CONCERN", my: "c", en: `Pores ${f.tag}`, vi: "" }, f.userId);
    await prisma.productTag.create({ data: { productId: f.productId, tagId: tag.id } });
    expect(await deleteTag({ id: tag.id }, f.userId)).toEqual({ products: 1 });
    expect(await prisma.tag.findUnique({ where: { id: tag.id } })).toBeNull();
    expect(await prisma.productTag.count({ where: { productId: f.productId } })).toBe(0);
    expect(await prisma.product.findUnique({ where: { id: f.productId } })).not.toBeNull();
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "tag.delete", entityId: tag.id } })).data).toMatchObject({ products: 1 });
  });
});

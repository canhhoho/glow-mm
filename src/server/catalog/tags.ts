import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { rawId } from "@/lib/schemas";
import { slugify } from "@/lib/slug";
import { toUnicode } from "@/lib/myanmar";
import { writeAudit } from "@/server/audit";
import { CatalogError } from "./products";

/**
 * P26 Đợt 3 — trang Tag (`/admin/tags`, `catalog:manage`): loại da / vấn đề da / thành phần dùng cho bộ lọc web khách
 * (`storeFilterOptions`, lọc theo `slug`) và gắn ở form SP. Ở đây tạo / sửa tên my-en-vi / xoá.
 * Mã (`slug`) tạo một lần từ tên tiếng Anh và KHÔNG đổi khi sửa tên (link lọc khách đã lưu vẫn đúng).
 * Tag không nằm trong mã duyệt SP (approval-rules) → xoá tag đang gắn SP chỉ bỏ tag khỏi SP, không bắt duyệt lại.
 */
export const TAG_KINDS = ["SKIN_TYPE", "CONCERN", "INGREDIENT"] as const;
const LOCALES = ["my", "en", "vi"] as const;

export async function listTagsAdmin() {
  const tags = await prisma.tag.findMany({
    orderBy: [{ kind: "asc" }, { slug: "asc" }],
    include: { translations: true, _count: { select: { products: true } } },
  });
  return tags.map((t) => ({
    id: t.id,
    kind: t.kind,
    slug: t.slug,
    products: t._count.products,
    names: Object.fromEntries(LOCALES.map((l) => [l, t.translations.find((x) => x.locale === l)?.name ?? ""])) as Record<(typeof LOCALES)[number], string>,
  }));
}

const name = (max = 80) => z.string().trim().max(max).transform((s) => toUnicode(s));
const namesSchema = z.object({
  my: name().pipe(z.string().min(1, "Cần tên tiếng Myanmar")),
  en: name().pipe(z.string().min(1, "Cần tên tiếng Anh")),
  vi: name(),
});
const createSchema = namesSchema.extend({ kind: z.enum(TAG_KINDS) });
const updateSchema = namesSchema.extend({ id: rawId });

const translations = (n: z.infer<typeof namesSchema>) => LOCALES.filter((l) => n[l]).map((l) => ({ locale: l, name: n[l] }));

export async function createTag(raw: unknown, userId: string) {
  const input = createSchema.parse(raw);
  const slug = slugify(input.en, "");
  if (!slug) throw new CatalogError("Tên tiếng Anh cần có chữ Latin để tạo mã tag");
  return prisma.$transaction(async (tx) => {
    if (await tx.tag.findUnique({ where: { kind_slug: { kind: input.kind, slug } } })) throw new CatalogError(`Đã có tag "${slug}" trong nhóm này`);
    const tag = await tx.tag.create({ data: { kind: input.kind, slug, translations: { create: translations(input) } } });
    await writeAudit(tx, { userId, action: "tag.create", entity: "Tag", entityId: tag.id, data: { kind: input.kind, slug, names: translations(input) } });
    return tag;
  });
}

export async function updateTagNames(raw: unknown, userId: string) {
  const input = updateSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    const tag = await tx.tag.findUnique({ where: { id: input.id }, include: { translations: true } });
    if (!tag) throw new CatalogError("Tag không còn tồn tại");
    await tx.tagTranslation.deleteMany({ where: { tagId: tag.id } });
    await tx.tagTranslation.createMany({ data: translations(input).map((t) => ({ tagId: tag.id, ...t })) });
    await writeAudit(tx, { userId, action: "tag.update", entity: "Tag", entityId: tag.id, data: { from: tag.translations.map((t) => ({ locale: t.locale, name: t.name })), to: translations(input) } });
    return tag;
  });
}

/** Xoá tag: bỏ khỏi mọi SP đang gắn (ProductTag cascade). Trả số SP bị bỏ tag. */
export async function deleteTag(raw: unknown, userId: string) {
  const { id } = z.object({ id: rawId }).parse(raw);
  return prisma.$transaction(async (tx) => {
    const tag = await tx.tag.findUnique({ where: { id }, include: { _count: { select: { products: true } } } });
    if (!tag) throw new CatalogError("Tag không còn tồn tại");
    await tx.tag.delete({ where: { id } });
    await writeAudit(tx, { userId, action: "tag.delete", entity: "Tag", entityId: id, data: { kind: tag.kind, slug: tag.slug, products: tag._count.products } });
    return { products: tag._count.products };
  });
}

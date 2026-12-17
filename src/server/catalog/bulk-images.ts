import "server-only";
import { prisma } from "@/lib/db";
import { productName } from "@/server/inventory/queries";
import type { ImageTarget } from "@/lib/image-sku";

/**
 * P26 Đợt 3 — danh sách SKU để trình duyệt khớp tên file ảnh (trang `/admin/products/images`).
 * SKU đang dùng của SP chưa ngừng kinh doanh; ảnh vẫn tải từng file qua `addProductImagesAction` (cùng đường với trang SP,
 * SP đã duyệt → ảnh vào bản chờ duyệt).
 */
export async function imageImportTargets(): Promise<ImageTarget[]> {
  const variants = await prisma.variant.findMany({
    where: { active: true, product: { archivedAt: null } },
    orderBy: { sku: "asc" },
    select: {
      sku: true,
      product: { select: { id: true, slug: true, translations: { select: { locale: true, name: true } }, _count: { select: { images: true } } } },
    },
  });
  return variants.map((v) => ({
    sku: v.sku.toUpperCase(),
    productId: v.product.id,
    productName: productName(v.product.translations, v.product.slug),
    images: v.product._count.images,
  }));
}

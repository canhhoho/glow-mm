import { getTranslations } from "next-intl/server";
import { requirePagePermission } from "@/server/auth/session";
import { imageImportTargets } from "@/server/catalog/bulk-images";
import { BulkImageImport } from "@/components/admin/bulk-image-import";
import { Page, PageHeader } from "@/components/admin/ui";

/** P26 Đợt 3 — nhập ảnh hàng loạt theo tên file = mã SKU. */
export default async function BulkImagesPage() {
  await requirePagePermission("catalog:manage");
  const [t, td, targets] = await Promise.all([getTranslations("BulkImages"), getTranslations("Docs"), imageImportTargets()]);
  return (
    <Page>
      <PageHeader title={t("title")} description={t("intro")} back={{ href: "/admin/products", label: td("back") }} />
      <BulkImageImport targets={targets} />
    </Page>
  );
}

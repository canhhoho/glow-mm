import { getTranslations } from "next-intl/server";
import { requirePagePermission } from "@/server/auth/session";
import { TrackingImportForm } from "@/components/admin/tracking-import-form";
import { Page, PageHeader } from "@/components/admin/ui";

/** P26 Đợt 2 — nhập mã vận đơn hàng loạt (bàn giao + gán mã / cập nhật mã). */
export default async function TrackingImportPage() {
  await requirePagePermission("orders:ship");
  const t = await getTranslations("TrackingImport");
  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} back={{ href: "/admin/orders", label: t("back") }} />
      <TrackingImportForm />
    </Page>
  );
}

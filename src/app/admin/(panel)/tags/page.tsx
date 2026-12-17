import { Plus, Save, Trash2 } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { requirePagePermission } from "@/server/auth/session";
import { listTagsAdmin, TAG_KINDS } from "@/server/catalog/tags";
import { createTagAction, deleteTagAction, updateTagAction } from "@/server/catalog/actions";
import { ActionForm } from "@/components/admin/action-form";
import { DataTable, fieldClass, fieldLabelClass, Page, PageHeader, Section, Td } from "@/components/admin/ui";
import { fmtInt } from "@/lib/format";

/**
 * P26 Đợt 3 — Tag: loại da / vấn đề da (bộ lọc web khách) và thành phần (trang SP). Tạo, sửa tên my/en/vi, xoá.
 * Domain: `server/catalog/tags.ts`; gắn tag cho SP vẫn ở form sản phẩm.
 */
export default async function TagsPage() {
  await requirePagePermission("catalog:manage");
  const [t, tags] = await Promise.all([getTranslations("Tags"), listTagsAdmin()]);
  const label = (n: { my: string; en: string; vi: string }) => n.vi || n.en || n.my;

  return (
    <Page>
      <PageHeader title={t("title")} description={t("intro")} />
      <Section title={t("create")} testId="tag-create">
        <ActionForm action={createTagAction} submitLabel={t("create")} okText={t("created")} icon={<Plus aria-hidden />} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className={fieldLabelClass}>
            <span>{t("kindLabel")}</span>
            <select name="kind" required defaultValue="SKIN_TYPE" className={fieldClass}>
              {TAG_KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}
            </select>
          </label>
          <NameFields t={t} />
        </ActionForm>
      </Section>

      {TAG_KINDS.map((kind) => {
        const rows = tags.filter((x) => x.kind === kind);
        return (
          <Section key={kind} title={`${t(`kind.${kind}`)} (${rows.length})`} testId={`tags-${kind}`}>
            <p className="text-xs text-muted-foreground">{t(`kindHint.${kind}`)}</p>
            <DataTable stack empty={t("empty")} head={[t("colName"), t("colProducts"), t("colActions")]} numeric={[1]} cols={["", "w-24", "md:w-[34rem]"]}>
              {rows.map((tag) => (
                <tr key={tag.id} data-testid="tag-row">
                  <Td>
                    <span className="block font-medium break-words" data-testid="tag-name">{label(tag.names)}</span>
                    <span className="block text-xs text-muted-foreground">{[tag.names.my, tag.names.en].filter(Boolean).join(" · ")}</span>
                    <span className="block font-mono text-xs text-muted-foreground">{tag.slug}</span>
                  </Td>
                  <Td label={t("colProducts")} numeric>{fmtInt(tag.products)}</Td>
                  <Td>
                    <details>
                      <summary className="cursor-pointer text-sm text-primary underline">{t("manage")}</summary>
                      <div className="mt-2 space-y-3">
                        <ActionForm action={updateTagAction} submitLabel={t("save")} okText={t("saved")} icon={<Save aria-hidden />} variant="outline" className="grid gap-2 sm:grid-cols-3">
                          <input type="hidden" name="tagId" value={tag.id} />
                          <NameFields t={t} values={tag.names} />
                        </ActionForm>
                        <ActionForm
                          action={deleteTagAction}
                          submitLabel={t("delete")}
                          okText={t("deleted")}
                          icon={<Trash2 aria-hidden />}
                          variant="destructive"
                          confirm={t("deleteConfirm", { name: label(tag.names), count: tag.products })}
                        >
                          <input type="hidden" name="tagId" value={tag.id} />
                        </ActionForm>
                      </div>
                    </details>
                  </Td>
                </tr>
              ))}
            </DataTable>
          </Section>
        );
      })}
    </Page>
  );
}

function NameFields({ t, values }: { t: Awaited<ReturnType<typeof getTranslations<"Tags">>>; values?: { my: string; en: string; vi: string } }) {
  return (
    <>
      <label className={fieldLabelClass}>
        <span>{t("nameMy")}</span>
        <input name="my" required maxLength={80} defaultValue={values?.my} className={fieldClass} />
      </label>
      <label className={fieldLabelClass}>
        <span>{t("nameEn")}</span>
        <input name="en" required maxLength={80} defaultValue={values?.en} className={fieldClass} />
      </label>
      <label className={fieldLabelClass}>
        <span>{t("nameVi")}</span>
        <input name="vi" maxLength={80} defaultValue={values?.vi} className={fieldClass} />
      </label>
    </>
  );
}

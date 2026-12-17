"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { FileField } from "@/components/admin/file-field";
import { Badge, checkboxClass, DataTable, Notice, Td } from "@/components/admin/ui";
import { FormMessage } from "@/components/ui/form-message";
import { addProductImagesAction } from "@/server/catalog/actions";
import { groupByProduct, matchImageFile, type ImageTarget } from "@/lib/image-sku";

const MAX_BYTES = 5 * 1024 * 1024;

type Result = { product: string; productId: string; added: number; error?: string };

/**
 * P26 Đợt 3 — nhập ảnh hàng loạt: chọn nhiều file đặt tên theo mã SKU → xem trước khớp SP → tải lần lượt từng file
 * qua `addProductImagesAction` (mỗi lần ≤ giới hạn 6MB của Server Action; server kiểm lại định dạng/kích thước).
 */
export function BulkImageImport({ targets }: { targets: ImageTarget[] }) {
  const t = useTranslations("BulkImages");
  const router = useRouter();
  const bySku = useMemo(() => new Map(targets.map((x) => [x.sku, x])), [targets]);
  const [files, setFiles] = useState<File[]>([]);
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [results, setResults] = useState<Result[] | null>(null);

  const matches = files.map((f) => ({ ...matchImageFile(f.name, bySku), size: f.size }));
  const groups = groupByProduct(matches).filter((g) => !onlyEmpty || g.target.images === 0);
  const unmatched = matches.filter((m) => !m.target);
  const tooBig = matches.filter((m) => m.target && m.size > MAX_BYTES);
  const skipped = groupByProduct(matches).filter((g) => onlyEmpty && g.target.images > 0);
  const toUpload = groups.reduce((s, g) => s + g.files.filter((f) => f.size <= MAX_BYTES).length, 0);

  async function upload() {
    setBusy(true);
    setResults(null);
    const byName = new Map(files.map((f) => [f.name, f]));
    const out: Result[] = [];
    let done = 0;
    for (const g of groups) {
      const r: Result = { product: g.target.productName, productId: g.target.productId, added: 0 };
      for (const m of g.files) {
        const file = byName.get(m.file);
        if (!file || file.size > MAX_BYTES) continue;
        setProgress(t("progress", { done, total: toUpload }));
        const fd = new FormData();
        fd.set("productId", g.target.productId);
        fd.set("files", file);
        const res = await addProductImagesAction(undefined, fd);
        done++;
        if (res?.error) { r.error = `${m.file}: ${res.error}`; break; }
        r.added++;
      }
      out.push(r);
    }
    setResults(out);
    setProgress("");
    setFiles([]);
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-xl border bg-card p-4">
        <p className="text-sm">{t("howTo")}</p>
        <ul className="list-disc pl-5 text-xs text-muted-foreground">
          <li>{t("rule1")}</li>
          <li>{t("rule2")}</li>
          <li>{t("rule3")}</li>
        </ul>
        <FileField
          name="files"
          multiple
          accept="image/jpeg,image/png,image/webp"
          aria-label={t("choose")}
          className="max-w-96"
          onChange={(e) => { setFiles([...(e.currentTarget.files ?? [])]); setResults(null); }}
        />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className={checkboxClass} checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} />
          {t("onlyEmpty")}
        </label>
      </div>

      {files.length > 0 && (
        <section className="space-y-2" data-testid="bulk-images-preview">
          <p className="text-sm font-medium" data-testid="bulk-images-summary">
            {t("summary", { files: files.length, matched: matches.length - unmatched.length, products: groups.length, upload: toUpload })}
          </p>
          {unmatched.length > 0 && <Notice tone="warning">{t("unmatched", { count: unmatched.length, names: unmatched.slice(0, 8).map((m) => m.file).join(", ") })}</Notice>}
          {tooBig.length > 0 && <Notice tone="warning">{t("tooBig", { names: tooBig.map((m) => m.file).join(", ") })}</Notice>}
          {skipped.length > 0 && <p className="text-xs text-muted-foreground">{t("skipped", { count: skipped.length })}</p>}
          <DataTable stack dense head={[t("colProduct"), t("colFiles"), t("colExisting")]} numeric={[2]}>
            {groups.map((g) => (
              <tr key={g.target.productId} data-testid="bulk-images-row">
                <Td><span className="font-medium">{g.target.productName}</span></Td>
                <Td label={t("colFiles")} className="font-mono text-xs break-all">{g.files.map((f) => f.file).join(", ")}</Td>
                <Td label={t("colExisting")} numeric>{g.target.images > 0 ? <Badge tone="neutral">{g.target.images}</Badge> : "—"}</Td>
              </tr>
            ))}
          </DataTable>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="lg" type="button" disabled={busy || toUpload === 0} onClick={upload}>
              <Upload aria-hidden /> {busy ? progress : t("upload", { count: toUpload })}
            </Button>
          </div>
        </section>
      )}

      {results && (
        <section className="space-y-1" data-testid="bulk-images-result">
          <FormMessage tone={results.some((r) => r.error) ? "error" : "success"}>
            {t("done", { added: results.reduce((s, r) => s + r.added, 0), products: results.filter((r) => r.added > 0).length })}
          </FormMessage>
          <ul className="text-sm">
            {results.map((r) => (
              <li key={r.productId}>
                <Link href={`/admin/products/${r.productId}`} className="text-primary underline">{r.product}</Link>: {t("added", { count: r.added })}
                {r.error && <span className="text-destructive"> — {r.error}</span>}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t("approvedNote")}</p>
        </section>
      )}
    </div>
  );
}

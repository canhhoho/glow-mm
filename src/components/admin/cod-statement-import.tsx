"use client";

import Link from "next/link";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { CircleCheck, FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";
import { codStatementAction, type CodStatementState } from "@/server/orders/actions";
import type { CodStatementRow, CodStatementStatus } from "@/server/orders/cod-statement";
import { checkboxClass, DataTable, fieldClass, fieldLabelClass, Td } from "./ui";
import { FileField } from "./file-field";
import { fmtInt } from "@/lib/format";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/lib/confirm";

const TONE: Record<CodStatementStatus, "success" | "warning" | "danger" | "neutral"> = {
  ready: "success", complete: "warning", noCod: "neutral", remitted: "neutral",
  notFound: "danger", ambiguous: "danger", notCod: "danger", mismatch: "danger", exception: "danger", status: "danger",
};
const actionable = (r: CodStatementRow) => r.status === "ready" || r.status === "complete";

/**
 * Đề xuất #4 — đối soát COD theo bảng đối soát VTP: chọn file → Kiểm tra (chỉ đọc) → bỏ tick đơn không muốn → Xác nhận.
 * Server lập lại kế hoạch từ DB khi xác nhận (cod-statement.ts).
 */
export function CodStatementImport() {
  const t = useTranslations("Cod.statement");
  const to = useTranslations("Orders");
  const [state, action, pending] = useActionState<CodStatementState, FormData>(codStatementAction, undefined);
  const rows = state?.rows ?? [];
  const ready = rows.filter(actionable);
  const completing = ready.filter((r) => r.status === "complete").length;
  const problems = rows.filter((r) => TONE[r.status] === "danger").length;
  const fileCashBack = rows.reduce((s, r) => s + r.cashBackMmk, 0);
  const readyCashBack = ready.reduce((s, r) => s + r.cashBackMmk, 0);

  const statusText = (r: CodStatementRow) =>
    r.status === "mismatch"
      ? t("status.mismatch", { vtp: fmtInt(r.productMmk), order: fmtInt(r.totalMmk ?? 0) })
      : r.status === "notCod"
        ? t("status.notCod", { amount: fmtInt(r.productMmk) })
        : r.status === "status"
          ? t("status.status", { status: to(`status.${r.orderStatus}`) })
          : t(`status.${r.status}`);

  return (
    <form
      action={action}
      className="space-y-3"
      onSubmit={(e) => {
        const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (submitter?.value !== "apply") return;
        const fd = new FormData(e.currentTarget);
        const ids = new Set(fd.getAll("orderId").map(String));
        const chosen = ready.filter((r) => ids.has(r.orderId!));
        const complete = fd.get("complete") === "on" ? chosen.filter((r) => r.status === "complete").length : 0;
        const received = chosen.filter((r) => r.status === "ready" || fd.get("complete") === "on").reduce((s, r) => s + r.cashBackMmk, 0);
        if (!askConfirm(t("confirm", { count: chosen.length, received: fmtInt(received), complete }))) e.preventDefault();
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t("help")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className={fieldLabelClass}>
          <span className="text-muted-foreground">{t("file")}</span>
          <FileField name="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" aria-label={t("file")} className="max-w-72" />
        </div>
        <Button type="submit" name="mode" value="preview" variant="outline" size="lg" disabled={pending}>
          <FileSpreadsheet aria-hidden />
          {t("check")}
        </Button>
      </div>

      {state?.error && <Notice tone="danger">{state.error}</Notice>}
      {state?.tooMany && <Notice tone="danger">{t("tooMany")}</Notice>}
      {state?.done && (
        <Notice tone={state.done.failures.length > 0 ? "warning" : "success"} role="status" data-testid="cod-statement-done">
          <p>{t("done", { count: state.done.remitted, received: fmtInt(state.done.receivedMmk), completed: state.done.completed })}</p>
          {state.done.failures.length > 0 && (
            <ul className="mt-1 list-inside list-disc text-sm">{state.done.failures.map((f) => <li key={f}>{f}</li>)}</ul>
          )}
        </Notice>
      )}
      {state?.parseErrors && state.parseErrors.length > 0 && (
        <Notice tone="warning">
          <ul className="list-inside list-disc text-sm" data-testid="cod-statement-parse-errors">
            {state.parseErrors.map((e) => <li key={e.line}>{t(`parse.${e.reason}`, { line: e.line, raw: e.raw })}</li>)}
          </ul>
        </Notice>
      )}

      {rows.length > 0 && (
        <div key={state?.nonce} className="space-y-3">
          <p className="text-sm tabular-nums" data-testid="cod-statement-summary">
            {t("summary", { rows: rows.length, cashBack: fmtInt(fileCashBack), ready: ready.length, readyCashBack: fmtInt(readyCashBack), problems })}
          </p>
          <input type="hidden" name="lines" value={JSON.stringify(state?.lines ?? [])} />
          <DataTable
            dense
            stack
            numeric={[3, 4, 5]}
            head={[<span key="pick" className="sr-only">{t("pick")}</span>, t("tracking"), t("order"), t("product"), t("fee"), t("cashBack"), t("statusCol")]}
          >
            {rows.map((r) => (
              <tr key={r.line} data-testid="cod-statement-row" data-status={r.status}>
                <Td>
                  {actionable(r) && (
                    <input type="checkbox" name="orderId" value={r.orderId} defaultChecked aria-label={t("select", { tracking: r.trackingNo })} className={checkboxClass} />
                  )}
                </Td>
                <Td label={t("tracking")}><span className="font-mono text-xs">{r.trackingNo}</span></Td>
                <Td label={t("order")}>
                  {r.orderId ? <Link href={`/admin/orders/${r.orderId}`} className="font-mono text-xs font-semibold text-primary hover:underline">{r.code}</Link> : "—"}
                </Td>
                <Td label={t("product")} numeric className="tabular-nums">{fmtInt(r.productMmk)}</Td>
                <Td label={t("fee")} numeric className="tabular-nums">{fmtInt(r.feeMmk)}</Td>
                <Td label={t("cashBack")} numeric className="font-semibold tabular-nums">{fmtInt(r.cashBackMmk)}</Td>
                <Td label={t("statusCol")}>
                  <span className="[&>span]:whitespace-normal"><Badge tone={TONE[r.status]}>{statusText(r)}</Badge></span>
                </Td>
              </tr>
            ))}
          </DataTable>
          {ready.length > 0 && (
            <div className="flex flex-wrap items-end gap-3">
              <label className={fieldLabelClass}>
                <span className="text-muted-foreground">{t("reference")}</span>
                <input name="reference" required maxLength={150} defaultValue={state?.reference ?? ""} className={cn(fieldClass, "w-64")} />
              </label>
              {completing > 0 && (
                <label className="flex items-center gap-2 pb-2 text-sm">
                  <input type="checkbox" name="complete" defaultChecked className={checkboxClass} />
                  {t("complete", { count: completing })}
                </label>
              )}
              <Button type="submit" name="mode" value="apply" size="lg" disabled={pending}>
                <CircleCheck aria-hidden />
                {t("apply")}
              </Button>
            </div>
          )}
        </div>
      )}
    </form>
  );
}

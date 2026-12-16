"use client";

import { ClipboardCheck, Truck } from "lucide-react";
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { confirmOrPrevent } from "@/lib/confirm";
import { bulkTrackingAction } from "@/server/orders/actions";
import type { TrackingPlanRow, TrackingState } from "@/server/orders/bulk-tracking";
import { DataTable, fieldClass, fieldLabelClass, Notice, Td } from "./ui";
import { cn } from "@/lib/utils";

/**
 * P26 Đợt 2 — trang Nhập mã vận đơn hàng loạt: dán → Kiểm tra (xem trước, không đổi gì) → Áp dụng.
 * Server lập lại kế hoạch khi áp dụng và báo kết quả từng đơn (bulk-tracking.ts).
 */
export function TrackingImportForm() {
  const t = useTranslations("TrackingImport");
  const to = useTranslations("Orders");
  const [state, action, pending] = useActionState<TrackingState, FormData>(bulkTrackingAction, undefined);
  const [text, setText] = useState("");
  const [carrier, setCarrier] = useState("VTP");
  const rows = state?.rows ?? [];
  const ship = rows.filter((r) => r.action === "ship").length;
  const update = rows.filter((r) => r.action === "update").length;
  const actionText = (r: TrackingPlanRow) =>
    r.action === "update"
      ? t("action.update", { current: r.current ?? "—" })
      : r.action === "error"
        ? r.reason === "status"
          ? t("action.status", { status: to(`status.${r.status}`) })
          : t("action.not_found")
        : t(`action.${r.action}`);
  const resultByLine = new Map((state?.results ?? []).map((r) => [r.line, r]));

  return (
    <form action={action} className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("hint")}</p>
      <label className={fieldLabelClass}>
        <span className="text-muted-foreground">{t("text")}</span>
        <textarea
          name="text"
          rows={8}
          required
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"OD-2612-0001\tVTP123456789"}
          className={cn(fieldClass, "h-auto py-2 font-mono")}
        />
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <label className={fieldLabelClass}>
          <span className="text-muted-foreground">{t("carrier")}</span>
          <input name="carrier" required maxLength={80} value={carrier} onChange={(e) => setCarrier(e.target.value)} className={cn(fieldClass, "w-40")} />
        </label>
        <Button type="submit" name="mode" value="preview" variant="outline" size="lg" disabled={pending || !text.trim()}>
          <ClipboardCheck aria-hidden />
          {t("check")}
        </Button>
        {state?.mode === "preview" && ship + update > 0 && (
          <Button
            type="submit"
            name="mode"
            value="apply"
            size="lg"
            disabled={pending}
            onClick={confirmOrPrevent(t("confirm", { ship, update }))}
          >
            <Truck aria-hidden />
            {t("apply", { count: ship + update })}
          </Button>
        )}
      </div>

      {state?.error && <Notice tone="danger">{state.error}</Notice>}
      {state?.tooMany && <Notice tone="danger">{t("tooMany")}</Notice>}
      {state?.parseErrors && state.parseErrors.length > 0 && (
        <Notice tone="warning">
          <ul className="list-inside list-disc text-sm" data-testid="tracking-parse-errors">
            {state.parseErrors.map((e) => (
              <li key={e.line}>{t(e.reason, { line: e.line, raw: e.raw })}</li>
            ))}
          </ul>
        </Notice>
      )}
      {state?.results && (
        <p role="status" className={cn("text-sm", state.results.some((r) => !r.ok) ? "text-warning" : "text-success")} data-testid="tracking-result">
          {t("result", { done: state.results.filter((r) => r.ok).length, total: state.results.length })}
        </p>
      )}
      {state && !state.error && !state.tooMany && rows.length === 0 && <p className="text-sm text-muted-foreground">{t("nothing")}</p>}
      {rows.length > 0 && (
        <DataTable stack head={[t("colLine"), t("colCode"), t("colTracking"), t("colAction")]}>
          {rows.map((r) => {
            const result = resultByLine.get(r.line);
            return (
              <tr key={r.line} data-testid="tracking-row">
                <Td className="tabular-nums">{r.line}</Td>
                <Td label={t("colCode")}><span className="font-mono text-xs">{r.code}</span></Td>
                <Td label={t("colTracking")}><span className="font-mono text-xs">{r.trackingNo}</span></Td>
                <Td label={t("colAction")} className={cn(r.action === "error" && "text-destructive")}>
                  {result ? (result.ok ? t(`done.${result.action!}`) : <span className="text-destructive">{result.message}</span>) : actionText(r)}
                </Td>
              </tr>
            );
          })}
        </DataTable>
      )}
    </form>
  );
}

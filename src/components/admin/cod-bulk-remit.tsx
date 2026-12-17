"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CircleCheck } from "lucide-react";
import { ActionForm } from "@/components/admin/action-form";
import { checkboxClass, DataTable, fieldClass, fieldLabelClass, Td } from "@/components/admin/ui";
import { remitCodBulkAction } from "@/server/orders/actions";
import { fmtInt } from "@/lib/format";

export type CodBulkRow = { id: string; code: string; totalMmk: number; carrier: string | null; trackingNo: string | null };

/**
 * P26 Đợt 3 — đối soát nhiều đơn COD theo một bảng đối soát của hãng (chỉ đơn thường, không ngoại lệ).
 * Tick đơn có trong bảng, nhập phí hãng từng đơn; tiền về = COD − phí. Server kiểm lại từng đơn như đối soát lẻ.
 */
export function CodBulkRemit({ rows }: { rows: CodBulkRow[] }) {
  const t = useTranslations("Cod");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [fees, setFees] = useState<Record<string, number>>({});
  const chosen = rows.filter((r) => selected.has(r.id));
  const fee = chosen.reduce((s, r) => s + (fees[r.id] ?? 0), 0);
  const received = chosen.reduce((s, r) => s + r.totalMmk - (fees[r.id] ?? 0), 0);
  const toggle = (id: string) => setSelected((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return (
    <ActionForm
      action={remitCodBulkAction}
      submitLabel={t("bulkSubmit", { count: chosen.length })}
      okText={t("saved")}
      confirm={t("bulkConfirm", { count: chosen.length, received: fmtInt(received) })}
      icon={<CircleCheck aria-hidden />}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t("bulkHelp")}</p>
      <DataTable
        dense
        stack
        numeric={[2, 3, 4]}
        head={[
          <input key="all" type="checkbox" aria-label={t("bulkSelectAll")} className={checkboxClass} checked={rows.length > 0 && selected.size === rows.length} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />,
          t("order"), t("gross"), t("bulkFee"), t("bulkReceived"),
        ]}
      >
        {rows.map((r) => {
          const on = selected.has(r.id);
          return (
            <tr key={r.id} data-testid="cod-bulk-row">
              <Td><input type="checkbox" name="orderId" value={r.id} aria-label={t("bulkSelect", { code: r.code })} className={checkboxClass} checked={on} onChange={() => toggle(r.id)} /></Td>
              <Td>
                <span className="font-mono font-semibold">{r.code}</span>
                {(r.carrier || r.trackingNo) && <span className="block text-xs text-muted-foreground">{[r.carrier, r.trackingNo].filter(Boolean).join(" · ")}</span>}
              </Td>
              <Td label={t("gross")} numeric className="tabular-nums">{fmtInt(r.totalMmk)}</Td>
              <Td label={t("bulkFee")} numeric>
                <input
                  name={`fee:${r.id}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={r.totalMmk}
                  step={1}
                  disabled={!on}
                  aria-label={t("bulkFeeFor", { code: r.code })}
                  value={fees[r.id] ?? ""}
                  placeholder="0"
                  onChange={(e) => setFees((cur) => ({ ...cur, [r.id]: Math.max(0, Number(e.target.value) || 0) }))}
                  className={`${fieldClass} w-28 text-right`}
                />
              </Td>
              <Td label={t("bulkReceived")} numeric className="font-semibold tabular-nums">{on ? fmtInt(r.totalMmk - (fees[r.id] ?? 0)) : "—"}</Td>
            </tr>
          );
        })}
      </DataTable>
      <div className="flex flex-wrap items-end gap-3">
        <label className={fieldLabelClass}>
          <span className="text-muted-foreground">{t("reference")}</span>
          <input name="reference" required maxLength={150} className={`${fieldClass} w-64`} />
        </label>
        <p className="pb-2 text-sm tabular-nums" data-testid="cod-bulk-total">{t("bulkTotal", { count: chosen.length, received: fmtInt(received), fee: fmtInt(fee) })}</p>
      </div>
    </ActionForm>
  );
}

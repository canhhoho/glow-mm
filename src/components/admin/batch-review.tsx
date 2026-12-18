import Link from "next/link";
import { useTranslations } from "next-intl";
import type { BatchReviewView } from "@/server/catalog/batch-review-text";

/**
 * §6.4 — hai ô ở form xác nhận lượt nhập Excel / áp bảng tính giá: "Gửi duyệt ngay" (bật sẵn) và
 * "Duyệt luôn" (chỉ người có quyền duyệt; P26 16/12/2026: BẬT sẵn — chủ shop vừa đặt vừa duyệt; không tự đăng SP mới). Server kiểm lại quyền.
 * `publishOption` (lượt nhập Excel, 18/12/2026): thêm ô "Đăng bán luôn" (bật sẵn) — chỉ có tác dụng cùng "Duyệt luôn" / chế độ một bước.
 */
export function BatchReviewOptions({ canApprove, compact = false, singleStep = false, publishOption = false }: { canApprove: boolean; compact?: boolean; singleStep?: boolean; publishOption?: boolean }) {
  const t = useTranslations("BatchReview");
  const publish = publishOption && (singleStep || canApprove) && (
    <label className="flex items-start gap-2">
      <input type="checkbox" name="publishNow" defaultChecked className="mt-0.5 size-4 accent-primary" data-testid="publish-now" />
      <span>
        {t("publishNow")}
        <span className="block text-xs text-muted-foreground">{t("publishNowHint")}</span>
      </span>
    </label>
  );
  // Đề xuất #1: chế độ một người duyệt — máy chủ luôn gửi + duyệt luôn, không còn ô chọn (trừ "Đăng bán luôn").
  if (singleStep) {
    return (
      <div className="space-y-1.5 text-sm">
        <p className="text-muted-foreground" data-testid="single-step-note">{t("singleStepNote")}</p>
        {publish}
      </div>
    );
  }
  // `compact` (trang Đặt giá): các ô xếp ngang trên thanh thao tác cạnh nút Lưu, gợi ý ngắn dưới mỗi ô,
  // giải thích đầy đủ trong phần mở rộng — cùng ô, cùng hành vi.
  return (
    <fieldset className={compact ? "flex flex-wrap items-start gap-x-6 gap-y-2 text-sm" : "space-y-1.5 text-sm"}>
      <legend className="sr-only">{t("legend")}</legend>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="submitNow" defaultChecked className="mt-0.5 size-4 accent-primary" />
        <span>
          {t("submitNow")}
          <span className="block text-xs text-muted-foreground">{compact ? t("submitNowShort") : t("submitNowHint")}</span>
        </span>
      </label>
      {canApprove && (
        <label className="flex items-start gap-2">
          <input type="checkbox" name="approveNow" defaultChecked className="mt-0.5 size-4 accent-primary" />
          <span>
            {t("approveNow")}
            <span className="block text-xs text-muted-foreground">{compact ? t("approveNowShort") : t("approveNowHint")}</span>
          </span>
        </label>
      )}
      {publish}
      {compact && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">{t("explain")}</summary>
          <p className="mt-1">{t("submitNow")}: {t("submitNowHint")}</p>
          {canApprove && <p className="mt-1">{t("approveNow")}: {t("approveNowHint")}</p>}
        </details>
      )}
    </fieldset>
  );
}

/** Kết quả gửi / duyệt theo từng SP (SP chưa đủ điều kiện / duyệt lỗi có link sang trang SP). */
export function BatchReviewSummary({ review }: { review: BatchReviewView }) {
  const t = useTranslations("BatchReview");
  const list = (items: BatchReviewView["notReady"]) => (
    <ul className="list-disc space-y-0.5 pl-5">
      {items.map((i) => (
        <li key={i.id}>
          <Link href={`/admin/products/${i.id}`} className="text-primary underline">{i.name}</Link>
          {i.reason && <span className="text-muted-foreground"> — {i.reason}</span>}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="space-y-1.5" data-testid="batch-review">
      <p>
        {t("submitted", { n: review.submitted + review.already })}
        {review.approved > 0 && ` · ${t("approved", { n: review.approved })}`}
        {review.published != null && <span data-testid="batch-published">{` · ${t("published", { n: review.published })}`}</span>}
      </p>
      {review.notReady.length > 0 && (
        <div>
          <p className="font-medium">{t("notReady", { n: review.notReady.length })}</p>
          {list(review.notReady)}
        </div>
      )}
      {review.needsReview && review.needsReview.length > 0 && (
        <div data-testid="batch-needs-review">
          <p className="font-medium text-warning">{t("needsReview", { n: review.needsReview.length })}</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {review.needsReview.map((i) => (
              <li key={i.id}>
                <Link href={`/admin/products/${i.id}#step-review`} className="text-primary underline">{i.name}</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {review.approveFailed.length > 0 && (
        <div>
          <p className="font-medium text-destructive">{t("approveFailed", { n: review.approveFailed.length })}</p>
          {list(review.approveFailed)}
        </div>
      )}
    </div>
  );
}

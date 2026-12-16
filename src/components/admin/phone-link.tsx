import { cn } from "@/lib/utils";

/**
 * P26 Đợt 2 — SĐT khách bấm gọi được (`tel:`): gọi khách là việc chính khi xác nhận đơn. Dùng chung admin + cổng CTV.
 * Không dùng trên nhãn in và trang của chính khách.
 */
export function PhoneLink({ phone, className, testId }: { phone: string; className?: string; testId?: string }) {
  return (
    <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className={cn("font-mono text-primary underline-offset-2 hover:underline", className)} data-testid={testId}>
      {phone}
    </a>
  );
}

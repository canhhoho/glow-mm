import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/admin/ui";
import type { OrderStatus, PaymentStatus } from "@/generated/prisma/client";

const STATUS_TONE: Record<OrderStatus, "neutral" | "success" | "warning" | "danger" | "brand"> = {
  AWAITING_STOCK: "warning",
  PENDING: "warning",
  PAYMENT_CONFIRMED: "brand",
  COD_CONFIRMED: "brand",
  PACKING: "brand",
  SHIPPING: "brand",
  COMPLETED: "success",
  CANCELLED: "neutral",
  RETURNED: "danger",
};

const PAY_TONE: Record<PaymentStatus, "neutral" | "success" | "warning" | "danger"> = {
  UNPAID: "neutral",
  PROOF_SUBMITTED: "warning",
  PAID: "success",
  REJECTED: "danger",
  REFUNDED: "neutral",
};

export async function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const t = await getTranslations("Orders");
  return <Badge tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Badge>;
}

/**
 * `codAwaiting`: đơn COD đã "Hoàn tất" (hãng đã thu tiền khách → PAID) nhưng tiền chưa đối soát về shop —
 * hiện "Đã thu hộ — chờ tiền về" cho khớp trang Đối soát COD, không gọi là "Đã thanh toán".
 */
export async function PaymentStatusBadge({ status, codAwaiting = false }: { status: PaymentStatus; codAwaiting?: boolean }) {
  const t = await getTranslations("Orders");
  if (status === "PAID" && codAwaiting) return <Badge tone="warning">{t("pay.codCollected")}</Badge>;
  return <Badge tone={PAY_TONE[status]}>{t(`pay.${status}`)}</Badge>;
}

import type { Prisma } from "@/generated/prisma/client";
import { PREPARING_STATUSES } from "./state-machine";

/**
 * Đề xuất #5 (17/12/2026): hàng việc đơn theo BƯỚC TIẾP THEO (cho nhân viên không cần thuộc trạng thái).
 * Chỉ là bộ lọc đọc trên trạng thái sẵn có — không thêm trạng thái, chuyển trạng thái vẫn qua state machine.
 * - call: COD chờ gọi xác nhận → nút hàng loạt "Xác nhận đơn COD".
 * - bank: chuyển khoản chờ kiểm tiền → xác nhận từng đơn (không có hàng loạt, cần xem đúng số tiền).
 * - pick: đã xác nhận, chưa chốt lô / in phiếu soạn → "In phiếu soạn + nhãn".
 * - vtp: đang chuẩn bị giao, chưa xuất file VTP → trang Xuất VTP.
 * - tracking: đang giao, chưa có mã vận đơn → trang Nhập mã vận đơn.
 */
export const ORDER_TASKS = ["call", "bank", "pick", "vtp", "tracking"] as const;
export type OrderTask = (typeof ORDER_TASKS)[number];

export const isOrderTask = (v: unknown): v is OrderTask => typeof v === "string" && (ORDER_TASKS as readonly string[]).includes(v);

export function orderTaskWhere(task: OrderTask): Prisma.OrderWhereInput {
  switch (task) {
    case "call":
      return { status: "PENDING", paymentMethod: "COD" };
    case "bank":
      return { status: "PENDING", paymentMethod: "BANK_TRANSFER" };
    case "pick":
      return { status: { in: [...PREPARING_STATUSES] }, pick: { is: null } };
    case "vtp":
      return { status: { in: [...PREPARING_STATUSES] }, vtpExportedAt: null };
    case "tracking":
      return { status: "SHIPPING", deliveries: { none: { trackingNo: { not: null } } } };
  }
}

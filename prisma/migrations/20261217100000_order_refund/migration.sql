-- P26 Đợt 2 (17/12/2026): ghi nhận hoàn tiền cho đơn đã thu tiền rồi huỷ / trả hết hàng (chuyển khoản).
-- Chỉ thêm cột (không xoá dữ liệu). Đơn đã hoàn tiền trước đây (paymentStatus = REFUNDED) giữ nguyên, các cột này null.
ALTER TABLE "Order" ADD COLUMN "refundedAt" TIMESTAMP(3),
ADD COLUMN "refundedMmk" INTEGER,
ADD COLUMN "refundNote" TEXT;

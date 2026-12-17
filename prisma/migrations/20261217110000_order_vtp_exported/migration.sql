-- P26 Đợt 2 (17/12/2026): đánh dấu đơn đã xuất file VTP để lần xuất sau không lẫn đơn cũ / tạo vận đơn trùng.
-- Chỉ thêm cột (không xoá dữ liệu). Đơn cũ = chưa đánh dấu.
ALTER TABLE "Order" ADD COLUMN "vtpExportedAt" TIMESTAMP(3);

-- P26 (16/12/2026, chủ shop duyệt Q3): SP mới mặc định TẮT đặt trước; bật riêng từng SP ở trang SP (tab Tồn & nhập hàng).
-- Chỉ đổi giá trị mặc định cho SP tạo sau này — SP đang có giữ nguyên lựa chọn hiện tại.
ALTER TABLE "Product" ALTER COLUMN "preorderEnabled" SET DEFAULT false;

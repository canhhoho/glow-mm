-- Reset dữ liệu kinh doanh để mở web mới từ đầu (chủ shop duyệt 16/12/2026).
-- XOÁ: kho (phiếu, sổ kho, tồn, lô, giữ hàng, chuyến hàng), giá (lần chạy giá, lịch sử giá),
--       sản phẩm (SP, biến thể, bản dịch, ảnh, tag gắn SP, combo, yêu cầu sửa, đánh giá, SP trong bộ sưu tập,
--       lịch sử import đầu kỳ), đơn hàng (đơn, dòng, soạn hàng, phân lô, lịch sử trạng thái, giao hàng,
--       chứng từ thanh toán, khách/địa chỉ giao theo đơn), lần trả hoa hồng CTV.
-- GIỮ: tài khoản (admin/CTV/khách) + địa chỉ tài khoản, hồ sơ CTV, danh mục, thương hiệu, tag, tỷ giá, kho/vị trí,
--       township, banner, bộ sưu tập (rỗng), cài đặt, nhật ký thao tác, token trợ lý AI, thống kê truy cập.
-- File ảnh trên ổ (storage) KHÔNG xoá — chỉ xoá dòng FileObject của ảnh SP / chứng từ; file thừa vô hại.
-- Deploy tự sao lưu trước khi chạy migration (ops/deploy.sh). Lấy lại dữ liệu = khôi phục bản sao lưu.
-- Prisma KHÔNG tự bọc migration trong transaction (đã thử 16/12/2026) → tự BEGIN/COMMIT: lỗi giữa chừng → không mất gì.
-- TRUNCATE không CASCADE: nếu sau này thêm bảng tham chiếu tới các bảng dưới mà quên liệt kê → lỗi, không xoá lan.

BEGIN;

-- 1) Ghi nhớ file của ảnh SP / chứng từ thanh toán / chứng từ trả hoa hồng (trừ file banner/icon danh mục dùng chung).
CREATE TEMP TABLE "_reset_files" ON COMMIT DROP AS
  SELECT "fileId" AS id FROM "ProductImage"
  UNION SELECT "fileId" FROM "PaymentProof"
  UNION SELECT "proofFileId" FROM "AffiliatePayout" WHERE "proofFileId" IS NOT NULL;
DELETE FROM "_reset_files" f
  WHERE EXISTS (SELECT 1 FROM "Banner" b WHERE b."desktopFileId" = f.id OR b."mobileFileId" = f.id)
     OR EXISTS (SELECT 1 FROM "Category" c WHERE c."iconFileId" = f.id);

-- 2) Sổ kho chỉ ghi thêm: tạm tắt chặn TRUNCATE trong transaction này, bật lại ngay sau.
ALTER TABLE "StockLedger" DISABLE TRIGGER "StockLedger_no_truncate";

TRUNCATE TABLE
  -- hoa hồng
  "AffiliatePayoutLine", "AffiliatePayout",
  -- đơn hàng
  "OrderPickLine", "OrderPick", "OrderAllocation", "OrderItem", "OrderStatusHistory",
  "PaymentProof", "Delivery", "Reservation", "Review", "Order", "Address", "Customer",
  -- kho
  "StockLedger", "StockBalance", "StockDocumentLine", "StockDocument", "Batch",
  "ShipmentAllocation", "ShipmentCost", "InboundShipment",
  -- giá
  "PriceRunLine", "PriceHistory", "PriceUpdateRun",
  -- sản phẩm
  "BundleItem", "Variant", "ProductTranslation", "ProductTag", "ProductImage", "ProductChangeRequest",
  "CollectionItem", "Product", "CatalogOpeningImport";

ALTER TABLE "StockLedger" ENABLE TRIGGER "StockLedger_no_truncate";

-- 3) Xoá dòng FileObject không còn ai dùng.
DELETE FROM "FileObject" WHERE id IN (SELECT id FROM "_reset_files");

COMMIT;

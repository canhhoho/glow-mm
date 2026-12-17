-- P26 Đợt 2 (17/12/2026): chốt mức hoa hồng ở Giá bán vào dòng đơn NGAY LÚC ĐẶT (kể cả đơn chưa có CTV),
-- để gán CTV sau dùng đúng mức lúc khách đặt thay vì mức hiện tại của biến thể.
-- Chỉ thêm cột (không xoá dữ liệu). Đơn cũ: đơn có CTV lấy mức đã chốt trên dòng; đơn chưa có CTV lấy mức hiện tại
-- của biến thể (không còn biết mức lúc đặt).
ALTER TABLE "OrderItem" ADD COLUMN "priceListCommissionMmk" INTEGER;

UPDATE "OrderItem" oi
SET "priceListCommissionMmk" = CASE WHEN o."affiliateId" IS NOT NULL THEN oi."commissionPerUnitMmk" ELSE v."affiliateCommissionMmk" END
FROM "Order" o, "Variant" v
WHERE o."id" = oi."orderId" AND v."id" = oi."variantId";

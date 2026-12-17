-- P26 (16/12/2026): đảo phiếu nhập đã ghi sổ = phiếu điều chỉnh (SL âm) trỏ về phiếu nhập gốc; mỗi phiếu nhập đảo tối đa một lần.
-- Chỉ THÊM cột + index + khoá ngoại (không đổi/xoá dữ liệu).
ALTER TABLE "StockDocument" ADD COLUMN "reversalOfId" TEXT;
CREATE UNIQUE INDEX "StockDocument_reversalOfId_key" ON "StockDocument"("reversalOfId");
ALTER TABLE "StockDocument" ADD CONSTRAINT "StockDocument_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "StockDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

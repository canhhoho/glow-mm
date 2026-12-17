-- P26 Đợt 3: huỷ chi trả hoa hồng bằng bút toán đảo (không xoá lần chi trả gốc). Chỉ thêm cột, không phá huỷ.
ALTER TABLE "AffiliatePayout" ADD COLUMN "reversalOfId" TEXT;

CREATE UNIQUE INDEX "AffiliatePayout_reversalOfId_key" ON "AffiliatePayout"("reversalOfId");

ALTER TABLE "AffiliatePayout" ADD CONSTRAINT "AffiliatePayout_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "AffiliatePayout"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

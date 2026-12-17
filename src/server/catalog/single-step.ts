import "server-only";
import { can, type Role } from "@/server/auth/roles";
import { getBoolSetting } from "@/server/settings";

/**
 * Đề xuất #1 (17/12/2026): cài đặt "Duyệt hai bước" (`catalog.twoStepApproval`) TẮT + người dùng có quyền duyệt → lưu SP
 * đã duyệt / giá / ảnh là áp dụng ngay (action gọi `approveNow` của `review.ts` ngay sau lần ghi — cùng kiểm tra mở bán,
 * cùng nhật ký); SP mới có nút "Đăng bán" một bước. Bật (mặc định) → quy trình gửi duyệt / duyệt như cũ.
 */
export async function singleStepApproval(role: Role | null | undefined): Promise<boolean> {
  if (!role || !can(role, "catalog:approve")) return false;
  return !(await getBoolSetting("catalog.twoStepApproval"));
}

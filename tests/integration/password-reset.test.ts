import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { registerPhoneCustomer } from "@/server/accounts/phone";
import * as passwordReset from "@/server/accounts/password-reset";
import { decidePasswordReset, expirePasswordResets, listPasswordResetRequests, pendingPasswordResetCount, RESET_TTL_DAYS } from "@/server/accounts/password-reset";
import { customerAuth } from "@/server/auth/customer-auth";

const OLD = "it-old-pass-1";
const NEW = "it-new-pass-2";
const DAY = 86_400_000;
const randomPhone = () => `09${(100_000_000 + (randomBytes(4).readUInt32BE() % 900_000_000)).toString()}`;
const signIn = (phoneNumber: string, password: string) => customerAuth.api.signInPhoneNumber({ body: { phoneNumber, password } });
const ip = () => `it-pw-${randomBytes(4).toString("hex")}`;

async function actor() {
  const u = await prisma.user.upsert({
    where: { email: "it-runner@glow.local" },
    update: {},
    create: { id: "it-runner", email: "it-runner@glow.local", name: "IT", role: "ADMIN" },
  });
  return u.id;
}

async function customer() {
  const phone = randomPhone();
  const { userId } = await registerPhoneCustomer({ name: "Ma Quen", phone, password: OLD, confirmPassword: OLD }, { ip: ip() });
  return { userId, phone };
}

/** Bản ghi "khách vừa tự đổi mật khẩu" kiểu cũ (trước P26: APPROVED, decidedById null). */
const autoRecord = (userId: string, phone: string, at = new Date()) =>
  prisma.passwordResetRequest.create({
    data: { userId, phone, status: "APPROVED", createdAt: at, decidedAt: at, expiresAt: new Date(at.getTime() + RESET_TTL_DAYS * DAY) },
  });

describe("Quên mật khẩu khách SĐT — P26 Q1: không còn tự đổi trên web; admin xử lý bản ghi cũ", () => {
  it("không còn hàm/endpoint tự đổi mật khẩu bằng SĐT", () => {
    expect("requestPasswordReset" in passwordReset).toBe(false);
    expect("requestResetSchema" in passwordReset).toBe(false);
  });

  it("admin bấm 'Đã kiểm tra' bản ghi cũ: ghi người xem, rời danh sách, có audit; mật khẩu không đổi", async () => {
    const admin = await actor();
    const { userId, phone } = await customer();
    const rec = await autoRecord(userId, phone);
    const countBefore = await pendingPasswordResetCount();
    const row = (await listPasswordResetRequests()).find((r) => r.id === rec.id)!;
    expect(row).toMatchObject({ phone, name: "Ma Quen", active: true, orders: 0 });
    expect(JSON.stringify(row)).not.toContain("passwordHash");

    await decidePasswordReset(rec.id, true, admin);
    expect(await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: rec.id } })).toMatchObject({ status: "APPROVED", passwordHash: null, decidedById: admin });
    expect(await pendingPasswordResetCount()).toBe(countBefore - 1);
    expect((await listPasswordResetRequests()).some((r) => r.id === rec.id)).toBe(false);
    expect(await prisma.auditLog.count({ where: { entityId: userId, action: "customer.passwordReset.approve", userId: admin } })).toBe(1);
    await expect(signIn(phone, OLD)).resolves.toBeTruthy();
    await expect(decidePasswordReset(rec.id, true, admin)).resolves.toBeUndefined(); // vẫn APPROVED → xem lại không lỗi, không đổi gì
  });

  it("bản ghi cũ quá 7 ngày không còn trong danh sách / số đếm", async () => {
    const { userId, phone } = await customer();
    const rec = await autoRecord(userId, phone, new Date(Date.now() - (RESET_TTL_DAYS + 1) * DAY));
    expect((await listPasswordResetRequests()).some((r) => r.id === rec.id)).toBe(false);
  });

  it("yêu cầu PENDING kiểu cũ (trước D3): admin xác nhận vẫn áp mật khẩu; cron đóng bản PENDING quá hạn", async () => {
    const admin = await actor();
    const { userId, phone } = await customer();
    const { hashPassword } = await import("better-auth/crypto");
    const now = new Date();
    const legacy = await prisma.passwordResetRequest.create({
      data: { userId, phone, passwordHash: await hashPassword(NEW), status: "PENDING", createdAt: now, expiresAt: new Date(now.getTime() + RESET_TTL_DAYS * DAY) },
    });
    await decidePasswordReset(legacy.id, true, admin);
    await expect(signIn(phone, NEW)).resolves.toBeTruthy();
    expect(await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ status: "APPROVED", passwordHash: null, decidedById: admin });

    const old = new Date(Date.now() - (RESET_TTL_DAYS + 1) * DAY);
    const expired = await prisma.passwordResetRequest.create({
      data: { userId, phone, passwordHash: "x", status: "PENDING", createdAt: old, expiresAt: new Date(old.getTime() + RESET_TTL_DAYS * DAY) },
    });
    expect(await expirePasswordResets()).toBeGreaterThanOrEqual(1);
    expect(await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: expired.id } })).toMatchObject({ status: "REJECTED", passwordHash: null, decidedById: null });
  });
});

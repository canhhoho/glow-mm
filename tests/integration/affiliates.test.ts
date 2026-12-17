import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  affiliateOrders,
  assignOrderAffiliate,
  createAffiliate,
  deleteAffiliate,
  getAffiliate,
  getAffiliateOrder,
  listAffiliates,
  recordPayout,
  reversePayout,
  setAffiliateActive,
  setAffiliateParent,
  setOrderCommissionRates,
  teamOverview,
  updateAffiliate,
} from "@/server/affiliates/affiliates";
import {
  approveApplication,
  MAX_PENDING_PER_INVITER,
  MAX_PER_IP_PER_HOUR,
  rejectApplication,
  submitApplication,
} from "@/server/affiliates/applications";
import { createOrder, findOrderForCustomer } from "@/server/orders/orders";
import { returnItems } from "@/server/orders/returns";
import { remitCod } from "@/server/orders/cod";
import { transitionOrder } from "@/server/orders/transitions";
import { admin, orderInput, saleFixture as baseSaleFixture, unpublishTestProducts, type SaleFixture } from "./fixtures";

// 18/11/2026: hoa hồng bán hàng chỉ theo mức MMK/cái ở Giá bán (không còn % theo CTV). SP mẫu của file này đặt
// 1 000 MMK/cái (= 10% giá 10 000 trước đây) để các số chi trả giữ nguyên; % tầng trên không đổi.
const saleFixture = async (...args: Parameters<typeof baseSaleFixture>) => {
  const f = await baseSaleFixture(...args);
  await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: 1_000 } });
  return f;
};

afterAll(unpublishTestProducts);

/** CTV test: user role AFFILIATE + hồ sơ CTV, mã riêng theo tag của fixture. */
async function makeAffiliate(
  f: SaleFixture,
  opts: { suffix?: string; rateBp?: number; active?: boolean; userActive?: boolean; parentId?: string } = {},
) {
  const code = `C${f.tag}${opts.suffix ?? ""}`;
  const user = await prisma.user.create({
    data: {
      id: `it-ctv-${code}`,
      email: `it-ctv-${code.toLowerCase()}@glow.local`,
      name: `CTV ${code}`,
      role: "AFFILIATE",
      active: opts.userActive ?? true,
    },
  });
  return prisma.affiliate.create({
    data: {
      userId: user.id,
      code,
      phone: "0911111111",
      commissionRateBp: opts.rateBp ?? 1000,
      active: opts.active ?? true,
      parentId: opts.parentId,
    },
  });
}

describe("Gắn CTV khi tạo đơn (P10)", () => {
  it("xoá CTV chưa phát sinh dữ liệu: xoá tài khoản, phiên, mật khẩu và ghi audit", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f);
    await prisma.session.create({ data: { id: `delete-${a.id}`, token: `delete-${a.id}`, userId: a.userId, expiresAt: new Date(Date.now() + 60_000) } });
    await prisma.account.create({ data: { id: `delete-${a.id}`, accountId: a.userId, providerId: "credential", userId: a.userId, password: "test-hash" } });
    await deleteAffiliate(a.id, admin(f));
    expect(await prisma.affiliate.findUnique({ where: { id: a.id } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: a.userId } })).toBeNull();
    expect(await prisma.session.count({ where: { userId: a.userId } })).toBe(0);
    expect(await prisma.account.count({ where: { userId: a.userId } })).toBe(0);
    expect(await prisma.auditLog.findFirst({ where: { action: "affiliate.delete", entityId: a.id } })).toMatchObject({ userId: f.userId });
  });

  it("không cho nhân viên đơn hàng hoặc kho xoá tài khoản", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f);
    for (const role of ["ORDER_STAFF", "WAREHOUSE_MANAGER"] as const) {
      await expect(deleteAffiliate(a.id, { userId: a.userId, role })).rejects.toMatchObject({ code: "forbidden" });
    }
    expect(await prisma.user.findUnique({ where: { id: a.userId } })).not.toBeNull();
  });

  it("chặn xoá CTV đã có đơn hàng và giữ nguyên dữ liệu", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f);
    const order = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: a.code } });
    await expect(deleteAffiliate(a.id, admin(f))).rejects.toMatchObject({ code: "in_use" });
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toMatchObject({ affiliateId: a.id });
    expect(await prisma.user.findUnique({ where: { id: a.userId } })).not.toBeNull();
  });

  it("chặn xoá CTV còn tuyến dưới", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f);
    const child = await makeAffiliate(f, { suffix: "D", parentId: a.id });
    await expect(deleteAffiliate(a.id, admin(f))).rejects.toMatchObject({ code: "in_use" });
    expect(await prisma.affiliate.findUnique({ where: { id: child.id } })).toMatchObject({ parentId: a.id });
  });

  it("link giới thiệu hợp lệ → đơn thuộc CTV, hoa hồng chốt theo mức ở Giá bán lúc đặt (không chốt % của CTV)", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f, { rateBp: 1200 });
    const order = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: a.code } });
    expect(order).toMatchObject({ affiliateId: a.id, affiliateSource: "LINK", commissionRateBp: null, channel: "WEB" });
    const unit = async () => (await prisma.orderItem.findFirstOrThrow({ where: { orderId: order.id } })).commissionPerUnitMmk;
    expect(await unit()).toBe(1_000);

    // Đổi mức ở Giá bán sau khi đặt → đơn cũ giữ mức lúc đặt. SP để trống mức → đơn mới không có hoa hồng bán hàng.
    await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: null } });
    expect(await unit()).toBe(1_000);
    const blank = await createOrder(orderInput(f, 1, { phone: "09781230002" }), { userId: null, affiliate: { source: "LINK", code: a.code } });
    expect(await getAffiliateOrder(a.id, blank.id)).toMatchObject({ commission: { commissionMmk: 0 } });
  });

  it("mã không tồn tại / CTV bị khoá / tài khoản bị khoá → đơn vẫn đặt được, không gắn CTV", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const locked = await makeAffiliate(f, { suffix: "L", active: false });
    const userLocked = await makeAffiliate(f, { suffix: "U", userActive: false });
    for (const code of ["ZZZZ9999", locked.code, userLocked.code]) {
      const order = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code } });
      expect(order).toMatchObject({ affiliateId: null, affiliateSource: null, commissionRateBp: null });
    }
  });

  it("CTV tự lên đơn: ghi người tạo + nguồn AFFILIATE, giữ kênh đã chọn", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f);
    const order = await createOrder(
      { ...orderInput(f, 2), channel: "FACEBOOK" },
      { userId: a.userId, affiliate: { source: "AFFILIATE", id: a.id } },
    );
    expect(order).toMatchObject({ affiliateId: a.id, affiliateSource: "AFFILIATE", createdById: a.userId, channel: "FACEBOOK" });
  });

  it("nhân viên lên đơn: không chọn CTV → không gắn CTV, không hoa hồng (kể cả SP có hoa hồng cố định); chọn CTV → tính cho CTV đó", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: 1_500 } });
    const own = await createOrder(orderInput(f, 1), { userId: f.userId });
    expect(own).toMatchObject({ affiliateId: null, affiliateSource: null, commissionRateBp: null, createdById: f.userId });
    expect(await prisma.orderItem.findMany({ where: { orderId: own.id }, select: { commissionPerUnitMmk: true } })).toEqual([{ commissionPerUnitMmk: null }]);

    const a = await makeAffiliate(f);
    const assigned = await createOrder(orderInput(f, 1, { phone: "09781230001" }), { userId: f.userId, affiliate: { source: "STAFF", id: a.id } });
    expect(assigned).toMatchObject({ affiliateId: a.id, affiliateSource: "STAFF" });
    expect(await prisma.orderItem.findMany({ where: { orderId: assigned.id }, select: { commissionPerUnitMmk: true } })).toEqual([{ commissionPerUnitMmk: 1_500 }]);
  });

  it("nhân viên gán CTV đã khoá → invalid_affiliate, không tạo đơn", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f, { active: false });
    await expect(
      createOrder(orderInput(f, 1), { userId: f.userId, affiliate: { source: "STAFF", id: a.id } }),
    ).rejects.toMatchObject({ code: "invalid_affiliate" });
    expect(await prisma.order.count({ where: { items: { some: { variantId: f.variantId } } } })).toBe(0);
  });

  it("hoàn thành đơn → ghi completedAt (mốc tính hạn giữ hoa hồng)", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f);
    const order = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: a.code } });
    const at = new Date("2026-10-01T03:00:00Z");
    await transitionOrder(order.id, "confirmCod", admin(f));
    await transitionOrder(order.id, "ship", admin(f), { fromLocationId: f.mm.id, carrier: "Test" });
    const done = await transitionOrder(order.id, "complete", admin(f), {}, at);
    expect(done).toMatchObject({ status: "COMPLETED", completedAt: at });
  });
});

const DAY = 24 * 60 * 60 * 1000;

/**
 * Đơn COD của CTV đã hoàn thành `daysAgo` ngày trước (qua hạn giữ 7 ngày nếu > 7).
 * Q4 (P26): mặc định đã đối soát tiền COD về cửa hàng — `remitted: false` để giữ đơn chưa đối soát.
 */
async function completedOrder(f: SaleFixture, affiliateCode: string, qty: number, daysAgo: number, opts: { remitted?: boolean } = {}) {
  const order = await createOrder(orderInput(f, qty), { userId: null, affiliate: { source: "LINK", code: affiliateCode } });
  await transitionOrder(order.id, "confirmCod", admin(f));
  await transitionOrder(order.id, "ship", admin(f), { fromLocationId: f.mm.id, carrier: "Test" });
  await transitionOrder(order.id, "complete", admin(f), {}, new Date(Date.now() - daysAgo * DAY));
  if (opts.remitted !== false) await remitCod({ orderId: order.id, receivedMmk: order.totalMmk, feeMmk: 0, reference: `R-${order.code}` }, admin(f));
  return order;
}

describe("Quản lý CTV + chi trả (P10b)", () => {
  it("tạo CTV: user AFFILIATE (mặc định tiếng Myanmar) + hồ sơ; trùng mã / email → lỗi riêng", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const base = { name: "Ko Aung", phone: "09 7812 3456", commissionPercent: "12.5", password: "mat-khau-tam-12" };
    const a = await createAffiliate({ ...base, email: `ctv-${f.tag.toLowerCase()}@glow.local`, code: `n${f.tag}` }, f.userId);
    expect(a).toMatchObject({ code: `N${f.tag}`, phone: "0978123456", commissionRateBp: 1250 });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: a.userId } })).toMatchObject({ role: "AFFILIATE", locale: "my" });

    await expect(
      createAffiliate({ ...base, email: `ctv2-${f.tag.toLowerCase()}@glow.local`, code: `N${f.tag}` }, f.userId),
    ).rejects.toMatchObject({ code: "code_taken" });
    await expect(
      createAffiliate({ ...base, email: `ctv-${f.tag.toLowerCase()}@glow.local`, code: `M${f.tag}` }, f.userId),
    ).rejects.toMatchObject({ code: "email_taken" });
    await expect(
      createAffiliate({ ...base, email: `ctv3-${f.tag.toLowerCase()}@glow.local`, code: "ab" }, f.userId),
    ).rejects.toMatchObject({ code: "invalid_code" });
  });

  it("sửa CTV: đổi email đăng nhập (ghi audit), trùng email → email_taken, bỏ trống email → giữ nguyên", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const a = await makeAffiliate(f, { suffix: "E" });
    const other = await makeAffiliate(f, { suffix: "F" });
    const otherEmail = (await prisma.user.findUniqueOrThrow({ where: { id: other.userId } })).email;
    const profile = { name: "Ko Aung", phone: "0911111111", code: a.code, commissionPercent: "10" };
    const newEmail = `ctv-moi-${f.tag.toLowerCase()}@tandcstore.com`;

    await updateAffiliate(a.id, { ...profile, email: ` ${newEmail.toUpperCase()} ` }, f.userId);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: a.userId } })).toMatchObject({ email: newEmail, name: "Ko Aung" });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: a.id, action: "affiliate.update" }, orderBy: { createdAt: "desc" } });
    expect(log.data).toMatchObject({ email: { to: newEmail } });

    await expect(updateAffiliate(a.id, { ...profile, email: otherEmail }, f.userId)).rejects.toMatchObject({ code: "email_taken" });
    await updateAffiliate(a.id, profile, f.userId);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.userId } })).email).toBe(newEmail);
  });

  it("khoá CTV: khoá hồ sơ + tài khoản, xoá phiên, ghi audit; mở khoá → hoạt động lại, đơn mới gắn CTV", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f, { suffix: "K" });
    await prisma.session.create({ data: { id: `lock-${a.id}`, token: `lock-${a.id}`, userId: a.userId, expiresAt: new Date(Date.now() + 60_000) } });

    await setAffiliateActive(a.id, false, f.userId);
    expect(await prisma.affiliate.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ active: false });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: a.userId } })).toMatchObject({ active: false });
    expect(await prisma.session.count({ where: { userId: a.userId } })).toBe(0);
    expect(await prisma.auditLog.findFirst({ where: { action: "affiliate.deactivate", entityId: a.id } })).toMatchObject({ userId: f.userId });
    const lockedOrder = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: a.code } });
    expect(lockedOrder.affiliateId).toBeNull();

    await setAffiliateActive(a.id, true, f.userId);
    expect(await prisma.affiliate.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ active: true });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: a.userId } })).toMatchObject({ active: true });
    expect(await prisma.auditLog.findFirst({ where: { action: "affiliate.activate", entityId: a.id } })).not.toBeNull();
    const order = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: a.code } });
    expect(order.affiliateId).toBe(a.id);

    await expect(setAffiliateActive("khong-ton-tai", false, f.userId)).rejects.toMatchObject({ code: "not_found" });
  });

  it("gán CTV cho đơn: chốt mức ở Giá bán, kho không có quyền, CTV bị khoá → lỗi", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const a = await makeAffiliate(f, { rateBp: 900 });
    const locked = await makeAffiliate(f, { suffix: "L", active: false });
    const order = await createOrder(orderInput(f, 1), { userId: null });
    const staff = { userId: f.userId, role: "ORDER_STAFF" as const };

    await expect(assignOrderAffiliate(order.id, a.id, { userId: f.userId, role: "WAREHOUSE_MANAGER" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(assignOrderAffiliate(order.id, locked.id, staff)).rejects.toMatchObject({ code: "not_found" });
    expect(await assignOrderAffiliate(order.id, a.id, staff)).toMatchObject({ affiliateId: a.id, affiliateSource: "STAFF", commissionRateBp: null });
    expect((await prisma.orderItem.findFirstOrThrow({ where: { orderId: order.id } })).commissionPerUnitMmk).toBe(1_000);
    expect(await assignOrderAffiliate(order.id, null, staff)).toMatchObject({ affiliateId: null, commissionRateBp: null });

    // Đơn đã huỷ: không gán / đổi CTV, không chỉnh %.
    await assignOrderAffiliate(order.id, a.id, staff);
    await transitionOrder(order.id, "cancel", staff, { reason: "Khách huỷ" });
    await expect(assignOrderAffiliate(order.id, null, staff)).rejects.toMatchObject({ code: "order_cancelled" });
    await expect(setOrderCommissionRates(order.id, { commissionPercent: "20" }, admin(f))).rejects.toMatchObject({
      code: "order_cancelled",
    });
  });

  it("chi trả: chỉ đơn qua hạn giữ; bấm 2 lần đồng thời chỉ ghi 1; không còn gì → nothing_due; đơn đã trả khoá gán CTV", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const a = await makeAffiliate(f, { rateBp: 1000 });
    const old = await completedOrder(f, a.code, 2, 10); // 20 000 → 2 000
    await completedOrder(f, a.code, 1, 2); // còn trong hạn giữ → chờ

    const detail = await getAffiliate(a.id);
    expect(detail!.summary).toMatchObject({ payableMmk: 2000, pendingMmk: 1000, paidMmk: 0 });

    const results = await Promise.allSettled([
      recordPayout(a.id, { note: "KBZPay 123" }, f.userId),
      recordPayout(a.id, { note: "KBZPay 123" }, f.userId),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "nothing_due" } });
    const payouts = await prisma.affiliatePayout.findMany({ where: { affiliateId: a.id }, include: { lines: true } });
    expect(payouts).toHaveLength(1);
    expect(payouts[0]).toMatchObject({ amountMmk: 2000, lines: [{ orderId: old.id, amountMmk: 2000 }] });

    await expect(assignOrderAffiliate(old.id, null, admin(f))).rejects.toMatchObject({ code: "order_paid" });
    expect((await getAffiliate(a.id))!.summary).toMatchObject({ payableMmk: 0, pendingMmk: 1000, paidMmk: 2000 });
  });

  it("P26 Đợt 3 — huỷ chi trả: bút toán đảo số âm trỏ về lần gốc, đơn đến hạn lại + mở khoá gán CTV; không huỷ hai lần / huỷ bút toán huỷ", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const a = await makeAffiliate(f, { rateBp: 1000 });
    const old = await completedOrder(f, a.code, 2, 10); // 2 000 đến hạn
    const payout = await recordPayout(a.id, { note: "Ghi nhầm" }, f.userId);
    expect((await getAffiliate(a.id))!.summary).toMatchObject({ payableMmk: 0, paidMmk: 2000 });

    await expect(reversePayout(payout.id, { reason: "x" }, f.userId)).rejects.toThrow();
    const results = await Promise.allSettled([
      reversePayout(payout.id, { reason: "Chưa chuyển tiền" }, f.userId),
      reversePayout(payout.id, { reason: "Chưa chuyển tiền" }, f.userId),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const reversal = await prisma.affiliatePayout.findUniqueOrThrow({ where: { reversalOfId: payout.id }, include: { lines: true } });
    expect(reversal).toMatchObject({ amountMmk: -2000, note: "Chưa chuyển tiền", lines: [{ orderId: old.id, amountMmk: -2000, kind: "SALE" }] });
    expect(await prisma.affiliatePayout.findUnique({ where: { id: payout.id } })).toMatchObject({ amountMmk: 2000 }); // lần gốc giữ nguyên
    await expect(reversePayout(payout.id, { reason: "Lần nữa" }, f.userId)).rejects.toMatchObject({ code: "payout_reversed" });
    await expect(reversePayout(reversal.id, { reason: "Huỷ bút toán" }, f.userId)).rejects.toMatchObject({ code: "payout_reversal" });
    expect(await prisma.auditLog.count({ where: { action: "affiliate.payout_reverse", entityId: a.id } })).toBe(1);

    // Đến hạn lại, chi lại được; đơn chưa còn tiền đã chi → đổi CTV được.
    expect((await getAffiliate(a.id))!.summary).toMatchObject({ payableMmk: 2000, paidMmk: 0 });
    expect(await assignOrderAffiliate(old.id, a.id, admin(f))).toMatchObject({ affiliateId: a.id });
    const again = await recordPayout(a.id, { note: "Chuyển thật" }, f.userId);
    expect(again.amountMmk).toBe(2000);
    expect((await getAffiliate(a.id))!.summary).toMatchObject({ payableMmk: 0, paidMmk: 2000 });
  });

  it("Q4: đơn COD qua hạn giữ nhưng chưa đối soát tiền → chưa đến hạn; đối soát xong → đến hạn và chi được", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const a = await makeAffiliate(f, { rateBp: 1000 });
    const cod = await completedOrder(f, a.code, 2, 10, { remitted: false }); // 2 000, tiền COD chưa về

    expect((await getAffiliate(a.id))!.summary).toMatchObject({ payableMmk: 0, pendingMmk: 2000, paidMmk: 0 });
    await expect(recordPayout(a.id, {}, f.userId)).rejects.toMatchObject({ code: "nothing_due" });

    await remitCod({ orderId: cod.id, receivedMmk: cod.totalMmk - 500, feeMmk: 500, reference: "VTP-01" }, admin(f));
    expect((await getAffiliate(a.id))!.summary).toMatchObject({ payableMmk: 2000, pendingMmk: 0 });
    const payout = await recordPayout(a.id, {}, f.userId);
    expect(payout).toMatchObject({ amountMmk: 2000 });
  });

  it("khách trả hàng sau khi đã chi → số âm trừ vào lần chi sau", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const a = await makeAffiliate(f, { rateBp: 1000 });
    const first = await completedOrder(f, a.code, 2, 10); // 2 000
    await recordPayout(a.id, {}, f.userId);

    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId: first.id } });
    await returnItems(first.id, { toLocationId: f.qc.id, lines: [{ orderItemId: item.id, qty: 1 }], reason: "Hỏng" }, admin(f));
    await completedOrder(f, a.code, 3, 9); // +3 000

    const orders = await affiliateOrders(a.id);
    expect(orders.find((o) => o.id === first.id)!.commission).toMatchObject({ commissionMmk: 1000, dueMmk: -1000 });
    const second = await recordPayout(a.id, {}, f.userId);
    expect(second.amountMmk).toBe(2000); // 3 000 − 1 000
  });

  it("tổng không dương → không cho chi", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const a = await makeAffiliate(f);
    await expect(recordPayout(a.id, {}, f.userId)).rejects.toMatchObject({ code: "nothing_due" });
  });

  it("chứng từ chi trả: kiểm theo nội dung file, không tin mime khai báo", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const a = await makeAffiliate(f);
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    for (const mime of ["application/pdf", "image/png"]) {
      await expect(recordPayout(a.id, {}, f.userId, { proof: { data: html, mime } })).rejects.toMatchObject({ code: "invalid_file" });
    }
  });
});

describe("Cổng CTV (P10c)", () => {
  it("CTV chỉ đọc được đơn của mình; dữ liệu không có giá vốn/lô", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    const mine = await makeAffiliate(f);
    const other = await makeAffiliate(f, { suffix: "X" });
    const order = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: mine.code } });
    const plain = await createOrder(orderInput(f, 1), { userId: null });

    const seen = await getAffiliateOrder(mine.id, order.id);
    expect(seen).toMatchObject({ id: order.id, recipientName: "Ma Hla", commission: { state: "pending", commissionMmk: 1000 } });
    expect(Object.keys(seen!.items[0]).sort()).toEqual(["commissionPerUnitMmk", "id", "name", "qty", "returnedQty", "sku", "unitPriceMmk"]);
    expect(await getAffiliateOrder(other.id, order.id)).toBeNull();
    expect(await getAffiliateOrder(mine.id, plain.id)).toBeNull();
  });
});

describe("Tìm CTV (P10b)", () => {
  it("tìm theo mã không khớp nhầm SĐT; gõ số thì tìm theo SĐT (bỏ 0 / +95 đầu)", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const a = await makeAffiliate(f);
    const byCode = await listAffiliates({ q: a.code.toLowerCase() });
    expect(byCode.map((x) => x.id)).toEqual([a.id]);
    const byPhone = await listAffiliates({ q: "+95 9 1111 1111" });
    expect(byPhone.map((x) => x.id)).toContain(a.id);
  });
});

describe("Hai tầng (P11a)", () => {
  // % tầng trên mặc định 2% (setting affiliate.uplineRateBp chưa đặt trong DB test).
  it("đơn của CTV cấp dưới chốt cấp trên + 2%; cấp trên bị khoá → không chốt; đổi tuyến sau không ảnh hưởng đơn cũ", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const up = await makeAffiliate(f, { suffix: "P" });
    const lockedUp = await makeAffiliate(f, { suffix: "Q", active: false });
    const down = await makeAffiliate(f, { suffix: "D", parentId: up.id });
    const orphan = await makeAffiliate(f, { suffix: "O", parentId: lockedUp.id });

    const o1 = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: down.code } });
    expect(o1).toMatchObject({ affiliateId: down.id, uplineAffiliateId: up.id, uplineRateBp: 200 });
    const o2 = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: orphan.code } });
    expect(o2).toMatchObject({ affiliateId: orphan.id, uplineAffiliateId: null, uplineRateBp: null });

    await prisma.affiliate.update({ where: { id: down.id }, data: { parentId: null } });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).uplineAffiliateId).toBe(up.id);
    const o3 = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: down.code } });
    expect(o3.uplineAffiliateId).toBeNull();

    // Nhân viên gán CTV cấp dưới → cũng chốt cấp trên.
    await prisma.affiliate.update({ where: { id: down.id }, data: { parentId: up.id } });
    const plain = await createOrder(orderInput(f, 1), { userId: null });
    expect(await assignOrderAffiliate(plain.id, down.id, admin(f))).toMatchObject({ uplineAffiliateId: up.id, uplineRateBp: 200 });
  });

  it("chi trả: cấp trên chỉ nhận dòng UPLINE, người bán chỉ SALE; chi đồng thời không trùng; trả hàng sau khi chi → trừ kỳ sau", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const up = await makeAffiliate(f, { suffix: "P" });
    const down = await makeAffiliate(f, { suffix: "D", parentId: up.id });
    const order = await completedOrder(f, down.code, 2, 10); // 20 000: bán 2 000, tầng trên 400

    expect((await getAffiliate(up.id))!.summary).toMatchObject({ payableMmk: 400, sale: { payableMmk: 0 }, upline: { payableMmk: 400 } });
    const both = await Promise.allSettled([recordPayout(up.id, {}, f.userId), recordPayout(up.id, {}, f.userId)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const upLines = await prisma.affiliatePayoutLine.findMany({ where: { payout: { affiliateId: up.id } } });
    expect(upLines).toMatchObject([{ orderId: order.id, kind: "UPLINE", amountMmk: 400 }]);

    const sale = await recordPayout(down.id, {}, f.userId);
    expect(sale.amountMmk).toBe(2000);
    expect(await prisma.affiliatePayoutLine.findMany({ where: { payoutId: sale.id } })).toMatchObject([{ kind: "SALE", amountMmk: 2000 }]);
    await expect(assignOrderAffiliate(order.id, null, admin(f))).rejects.toMatchObject({ code: "order_paid" });

    // Khách trả 1 món sau khi đã chi cả hai → mỗi bên âm phần của mình.
    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    await returnItems(order.id, { toLocationId: f.qc.id, lines: [{ orderItemId: item.id, qty: 1 }], reason: "Hỏng" }, admin(f));
    await completedOrder(f, down.code, 3, 9); // tầng trên +600
    expect((await getAffiliate(up.id))!.summary.payableMmk).toBe(400); // 600 − 200
    expect((await recordPayout(up.id, {}, f.userId)).amountMmk).toBe(400);
  });
});

describe("Đăng ký qua link mời + duyệt (P11b)", () => {
  const form = (invite: string, tag: string, extra: Record<string, string> = {}) => ({
    invite,
    name: `Ko Moi ${tag}`,
    phone: `09 ${String(parseInt(tag.slice(0, 6), 16) % 100_000_000).padStart(8, "0")}`,
    email: `moi-${tag.toLowerCase()}@glow.local`,
    password: "mat-khau-moi-12",
    confirmPassword: "mat-khau-moi-12",
    ...extra,
  });
  const ip = (f: SaleFixture, n = 0) => `10.${f.tag}.${n}`;

  it("gửi đơn → duyệt: tạo user AFFILIATE dưới người mời, đăng nhập bằng mật khẩu đã đặt, xoá hash; duyệt lần 2 bị chặn", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const inviter = await makeAffiliate(f, { suffix: "I" });
    const app = await submitApplication(form(inviter.code.toLowerCase(), f.tag), { ip: ip(f) });
    expect(app).toMatchObject({ inviterId: inviter.id, status: "PENDING", phone: expect.stringMatching(/^09/) });
    expect(app!.passwordHash).toBeTruthy();

    const a = await approveApplication(app!.id, { code: `J${f.tag}`, commissionPercent: "8" }, f.userId);
    expect(a).toMatchObject({ code: `J${f.tag}`, parentId: inviter.id, commissionRateBp: 800 });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: a!.userId }, include: { accounts: true } });
    expect(user).toMatchObject({ role: "AFFILIATE", email: `moi-${f.tag.toLowerCase()}@glow.local` });
    expect(user.accounts[0].password).toBe(app!.passwordHash);
    expect(await prisma.affiliateApplication.findUniqueOrThrow({ where: { id: app!.id } })).toMatchObject({
      status: "APPROVED",
      passwordHash: null,
      affiliateId: a!.id,
    });
    await expect(approveApplication(app!.id, { code: `K${f.tag}`, commissionPercent: "8" }, f.userId)).rejects.toMatchObject({
      code: "not_pending",
    });
  });

  it("từ chối xoá hash; link sai / email đã có / đơn trùng / bot (honeypot) bị chặn hoặc bỏ qua", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const inviter = await makeAffiliate(f, { suffix: "I" });
    const locked = await makeAffiliate(f, { suffix: "L", active: false });

    await expect(submitApplication(form(locked.code, f.tag), { ip: ip(f) })).rejects.toMatchObject({ code: "invalid_invite" });
    await expect(submitApplication(form(inviter.code, f.tag, { email: "it-runner@glow.local" }), { ip: ip(f) })).rejects.toMatchObject({
      code: "email_taken",
    });
    expect(await submitApplication(form(inviter.code, f.tag), { ip: ip(f), honeypot: "http://spam" })).toBeNull();

    const app = await submitApplication(form(inviter.code, f.tag), { ip: ip(f) });
    await expect(submitApplication(form(inviter.code, f.tag), { ip: ip(f, 1) })).rejects.toMatchObject({ code: "duplicate" });
    await rejectApplication(app!.id, "Không đủ điều kiện", f.userId);
    expect(await prisma.affiliateApplication.findUniqueOrThrow({ where: { id: app!.id } })).toMatchObject({
      status: "REJECTED",
      passwordHash: null,
      note: "Không đủ điều kiện",
    });
    await expect(rejectApplication(app!.id, "", f.userId)).rejects.toMatchObject({ code: "not_pending" });
  });

  it("chống spam: tối đa đơn chờ mỗi người mời và số đơn mỗi giờ mỗi IP", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const inviter = await makeAffiliate(f, { suffix: "I" });
    await prisma.affiliateApplication.createMany({
      data: Array.from({ length: MAX_PENDING_PER_INVITER }, (_, i) => ({
        inviterId: inviter.id,
        name: `Spam ${i}`,
        phone: `09${f.tag.slice(0, 4)}${String(i).padStart(4, "0")}`.replace(/[A-F]/g, "1"),
        email: `spam-${i}-${f.tag.toLowerCase()}@glow.local`,
      })),
    });
    await expect(submitApplication(form(inviter.code, f.tag), { ip: ip(f, 2) })).rejects.toMatchObject({ code: "too_many" });

    const other = await makeAffiliate(f, { suffix: "O" });
    const now = new Date();
    for (let i = 0; i < MAX_PER_IP_PER_HOUR; i++) {
      await submitApplication(form(other.code, f.tag, { email: `ip-${i}-${f.tag.toLowerCase()}@glow.local`, phone: `09 7${String(parseInt(f.tag, 16) % 1_000_000).padStart(6, "0")}${i}` }), {
        ip: ip(f, 3),
        now,
      });
    }
    await expect(
      submitApplication(form(other.code, f.tag, { email: `ip-9-${f.tag.toLowerCase()}@glow.local`, phone: `09 7${String(parseInt(f.tag, 16) % 1_000_000).padStart(6, "0")}9` }), { ip: ip(f, 3), now }),
    ).rejects.toMatchObject({ code: "too_many" });
  });

  it("đổi cấp trên: chặn vòng (chính mình / tuyến dưới), cho phép bỏ cấp trên", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 1 }]);
    const a = await makeAffiliate(f, { suffix: "A" });
    const b = await makeAffiliate(f, { suffix: "B", parentId: a.id });
    const c = await makeAffiliate(f, { suffix: "C", parentId: b.id });
    await expect(setAffiliateParent(a.id, a.id, f.userId)).rejects.toMatchObject({ code: "cycle" });
    await expect(setAffiliateParent(a.id, c.id, f.userId)).rejects.toMatchObject({ code: "cycle" });
    await setAffiliateParent(c.id, a.id, f.userId);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: c.id } })).parentId).toBe(a.id);
    await setAffiliateParent(c.id, null, f.userId);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: c.id } })).parentId).toBeNull();
  });
});

describe("Tuyến dưới (P11c)", () => {
  it("tổng hợp theo từng CTV cấp dưới + người đã chuyển tuyến; không trả thông tin khách", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const up = await makeAffiliate(f, { suffix: "P" });
    const d1 = await makeAffiliate(f, { suffix: "D1", parentId: up.id });
    const d2 = await makeAffiliate(f, { suffix: "D2", parentId: up.id });
    await completedOrder(f, d1.code, 2, 10); // tầng trên 400 đến hạn
    await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: d2.code } }); // tầng trên 200 chờ
    await setAffiliateParent(d2.id, null, f.userId); // d2 chuyển ra → đơn cũ vẫn tính cho up (former)

    const team = await teamOverview(up.id);
    expect(team.uplineRateBp).toBe(200);
    expect(team.children.map((c) => c.code)).toEqual([d1.code]);
    expect(team.children[0]).toMatchObject({ monthOrders: 1, commission: { payableMmk: 400, pendingMmk: 0 } });
    expect(team.former).toMatchObject({ pendingMmk: 200 });
    expect(team.total).toMatchObject({ payableMmk: 400, pendingMmk: 200 });
    expect(JSON.stringify(team)).not.toMatch(/Ma Hla|0978123456|Bo Aung Kyaw/);
  });
});

describe("Admin chỉnh % (P13)", () => {
  it("% tầng trên riêng của cấp trên được chốt vào đơn; để trống → % chung; đổi sau không ảnh hưởng đơn cũ", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const up = await makeAffiliate(f, { suffix: "P" });
    const down = await makeAffiliate(f, { suffix: "D", parentId: up.id });
    await prisma.affiliate.update({ where: { id: up.id }, data: { uplineRateBp: 300 } });
    const o1 = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: down.code } });
    expect(o1.uplineRateBp).toBe(300);

    // Admin để trống ô % tầng trên qua form hồ sơ → quay về % chung.
    await updateAffiliate(
      up.id,
      { name: "Up", phone: "0911111111", code: up.code, commissionPercent: "10", uplinePercent: "" },
      f.userId,
    );
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: up.id } })).uplineRateBp).toBeNull();
    const o2 = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: down.code } });
    expect(o2.uplineRateBp).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).uplineRateBp).toBe(300);

    await updateAffiliate(up.id, { name: "Up", phone: "0911111111", code: up.code, commissionPercent: "10", uplinePercent: "4.5" }, f.userId);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: up.id } })).uplineRateBp).toBe(450);
  });

  it("chỉnh % trên đơn chưa chi trả → hoa hồng tính lại; đơn đã chi trả bị khoá; NV đơn hàng không có quyền", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    const up = await makeAffiliate(f, { suffix: "P" });
    const down = await makeAffiliate(f, { suffix: "D", parentId: up.id });
    const solo = await makeAffiliate(f, { suffix: "S" });
    const order = await completedOrder(f, down.code, 2, 10); // 20 000

    await expect(
      setOrderCommissionRates(order.id, { commissionPercent: "15" }, { userId: f.userId, role: "ORDER_STAFF" }),
    ).rejects.toMatchObject({ code: "forbidden" });

    // 18/11/2026: đơn mới không có % bán hàng (theo mức ở Giá bán) → ô % bán hàng bị bỏ qua; % tầng trên vẫn chỉnh được.
    await setOrderCommissionRates(order.id, { commissionPercent: "15", uplinePercent: "5" }, admin(f));
    const mine = (await affiliateOrders(down.id)).find((o) => o.id === order.id)!;
    expect(mine.commission.commissionMmk).toBe(2000); // 2 × 1 000 (mức ở Giá bán), không đổi
    expect(mine.uplineCommission!.commissionMmk).toBe(1000); // 20 000 × 5%

    // Đơn cũ đã chốt % bán hàng (trước 18/11/2026): vẫn chỉnh % được, % chỉ áp cho dòng không có mức cố định.
    const plain = await createOrder(orderInput(f, 1), { userId: null, affiliate: { source: "LINK", code: solo.code } });
    expect(await setOrderCommissionRates(plain.id, { commissionPercent: "8", uplinePercent: "9" }, admin(f))).toMatchObject({
      commissionRateBp: null,
      uplineRateBp: null, // không có cấp trên → bỏ qua
    });
    await prisma.order.update({ where: { id: plain.id }, data: { commissionRateBp: 1000 } });
    expect(await setOrderCommissionRates(plain.id, { commissionPercent: "8" }, admin(f))).toMatchObject({ commissionRateBp: 800 });

    await recordPayout(down.id, {}, f.userId);
    await expect(setOrderCommissionRates(order.id, { commissionPercent: "20" }, admin(f))).rejects.toMatchObject({ code: "order_paid" });
  });
});

describe("Hoa hồng cố định theo sản phẩm (MMK/cái)", () => {
  it("tạo đơn có CTV chốt mức của biến thể; đổi mức sau không ảnh hưởng; khách không thấy mức", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: 1500 } });
    const a = await makeAffiliate(f, { rateBp: 1000 });
    const order = await createOrder(orderInput(f, 2), { userId: null, affiliate: { source: "LINK", code: a.code } });
    const plain = await createOrder(orderInput(f, 1), { userId: null });
    expect((await prisma.orderItem.findFirstOrThrow({ where: { orderId: order.id } })).commissionPerUnitMmk).toBe(1500);
    expect((await prisma.orderItem.findFirstOrThrow({ where: { orderId: plain.id } })).commissionPerUnitMmk).toBeNull();

    await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: 4000 } });
    // 2 cái × 1.500 (không phải 10% × 20.000 = 2.000), mức mới không áp vào đơn cũ.
    expect((await getAffiliateOrder(a.id, order.id))!.commission).toMatchObject({ commissionMmk: 3000, baseMmk: 20_000 });
    const forCustomer = await findOrderForCustomer(order.code, "+95 9 7812 3456");
    expect(forCustomer!.items[0]).not.toHaveProperty("commissionPerUnitMmk");
    expect(forCustomer!.items[0]).not.toHaveProperty("priceListCommissionMmk");
  });

  it("gán / đổi / bỏ CTV sau khi đặt: dùng mức ở Giá bán LÚC ĐẶT (P26 Đợt 2), không dùng mức hiện tại; bỏ CTV → xoá", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 5 }]);
    await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: 1200 } });
    const a = await makeAffiliate(f);
    const b = await makeAffiliate(f, { suffix: "B2" });
    const order = await createOrder(orderInput(f, 1), { userId: null });
    const item = async () => prisma.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    expect(await item()).toMatchObject({ priceListCommissionMmk: 1200, commissionPerUnitMmk: null });

    // Shop nâng hoa hồng sau khi khách đặt → gán CTV vẫn theo mức 1.200 lúc đặt.
    await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: 3000 } });
    await assignOrderAffiliate(order.id, a.id, admin(f));
    expect((await item()).commissionPerUnitMmk).toBe(1200);
    await assignOrderAffiliate(order.id, b.id, admin(f));
    expect((await item()).commissionPerUnitMmk).toBe(1200);
    await assignOrderAffiliate(order.id, null, admin(f));
    expect(await item()).toMatchObject({ commissionPerUnitMmk: null, priceListCommissionMmk: 1200 });
  });

  it("chi trả theo mức cố định; cấp trên vẫn hưởng % trên tiền hàng", async () => {
    const f = await saleFixture([{ lot: "A", expiryInDays: 400, qty: 10 }]);
    await prisma.variant.update({ where: { id: f.variantId }, data: { affiliateCommissionMmk: 1200 } });
    const parent = await makeAffiliate(f, { suffix: "P" });
    const child = await makeAffiliate(f, { suffix: "K", parentId: parent.id });
    const order = await completedOrder(f, child.code, 3, 10); // 3 × 10.000 = 30.000
    const seller = await recordPayout(child.id, {}, f.userId);
    expect(seller).toMatchObject({ amountMmk: 3 * 1200 });
    const up = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { uplineRateBp: true } });
    const upline = await recordPayout(parent.id, {}, f.userId);
    expect(upline).toMatchObject({ amountMmk: Math.floor((30_000 * (up.uplineRateBp ?? 0)) / 10_000) });
  });
});

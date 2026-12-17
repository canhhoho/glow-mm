import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createDocument, postDocument, reverseReceipt } from "@/server/inventory/documents";
import { createOrder } from "@/server/orders/orders";
import { transitionOrder } from "@/server/orders/transitions";
import { admin, balance, makeFixture, orderInput, saleFixture, unpublishTestProducts, type Fixture } from "./fixtures";

afterAll(unpublishTestProducts);

// P26 (16/12/2026): đảo phiếu nhập đã ghi sổ = phiếu điều chỉnh SL âm trỏ về phiếu gốc + (tuỳ chọn) nháp nhập lại.
const receive = async (f: Fixture, lines: { lot: string; qty: number; vnd: number; tester?: boolean }[]) => {
  const doc = await createDocument(
    { type: "RECEIVE", toId: f.mm.id, lines: lines.map((l) => ({ variantId: f.variantId, lotNo: l.lot, unitCostVnd: l.vnd, qty: l.qty, stockType: l.tester ? "TESTER" : "SELLABLE" })) },
    f.userId,
  );
  await postDocument(doc.id, f.userId);
  return doc;
};
const lot = (f: Fixture, lotNo: string) => prisma.batch.findFirstOrThrow({ where: { variantId: f.variantId, lotNo } });

describe("Đảo phiếu nhập đã ghi sổ (P26)", () => {
  it("đảo trọn phiếu: tồn từng lô × loại tồn về như trước, phiếu gốc giữ Đã ghi sổ, có nháp nhập lại; không đảo lần hai", async () => {
    const f = await makeFixture();
    const doc = await receive(f, [
      { lot: "R1", qty: 10, vnd: 100_000 },
      { lot: "R1", qty: 2, vnd: 100_000, tester: true },
      { lot: "R2", qty: 5, vnd: 120_000 },
    ]);
    const [r1, r2] = [await lot(f, "R1"), await lot(f, "R2")];
    expect([await balance(r1.id, f.mm.id), await balance(r1.id, f.mm.id, "TESTER"), await balance(r2.id, f.mm.id)]).toEqual([10, 2, 5]);

    const res = await reverseReceipt({ id: doc.id, reason: "nhập sai số lượng", redo: true }, f.userId);
    expect([await balance(r1.id, f.mm.id), await balance(r1.id, f.mm.id, "TESTER"), await balance(r2.id, f.mm.id)]).toEqual([0, 0, 0]);

    const reversal = await prisma.stockDocument.findUniqueOrThrow({ where: { id: res.reversal.id }, include: { lines: true, ledger: true } });
    expect(reversal).toMatchObject({ type: "ADJUST", status: "POSTED", toId: f.mm.id, reversalOfId: doc.id });
    expect(reversal.reason).toContain(doc.code);
    expect(reversal.ledger.map((l) => l.qtyDelta).sort((a, b) => a - b)).toEqual([-10, -5, -2]);
    expect((await prisma.stockDocument.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe("POSTED");
    expect(await prisma.auditLog.count({ where: { action: "stock.reverse", entityId: doc.id } })).toBe(1);

    // Nháp nhập lại: cùng kho, cùng lô / SL / loại tồn / giá mua; ghi sổ lại → tồn trở lại.
    const redo = await prisma.stockDocument.findUniqueOrThrow({ where: { id: res.redo!.id }, include: { lines: { include: { batch: true } } } });
    expect(redo).toMatchObject({ type: "RECEIVE", status: "DRAFT", toId: f.mm.id });
    // Prisma không đảm bảo thứ tự dòng khi không orderBy → sắp theo lô + loại tồn trước khi so.
    const redoLines = redo.lines.map((l) => [l.batch!.lotNo, l.stockType, l.qty, l.unitCostVnd] as const);
    expect([...redoLines].sort((a, b) => `${a[0]}|${a[1]}`.localeCompare(`${b[0]}|${b[1]}`))).toEqual([
      ["R1", "SELLABLE", 10, 100_000],
      ["R1", "TESTER", 2, 100_000],
      ["R2", "SELLABLE", 5, 120_000],
    ]);
    await expect(reverseReceipt({ id: doc.id, reason: "lần hai" }, f.userId)).rejects.toThrow(/đã được đảo/);
    await postDocument(redo.id, f.userId);
    expect(await balance(r1.id, f.mm.id)).toBe(10);
  });

  it("giá vốn lô tính lại không gồm phiếu đã đảo; không tạo nháp khi redo = false", async () => {
    const f = await makeFixture();
    await receive(f, [{ lot: "C1", qty: 10, vnd: 100_000 }]);
    const second = await receive(f, [{ lot: "C1", qty: 10, vnd: 200_000 }]);
    expect((await lot(f, "C1")).unitCostVnd).toBe(150_000);
    const drafts = await prisma.stockDocument.count({ where: { status: "DRAFT", lines: { some: { variantId: f.variantId } } } });
    const res = await reverseReceipt({ id: second.id, reason: "sai giá", redo: false }, f.userId);
    expect(res.redo).toBeNull();
    expect((await lot(f, "C1")).unitCostVnd).toBe(100_000);
    expect(await balance((await lot(f, "C1")).id, f.mm.id)).toBe(10);
    expect(await prisma.stockDocument.count({ where: { status: "DRAFT", lines: { some: { variantId: f.variantId } } } })).toBe(drafts);
  });

  it("hàng của phiếu đã xuất một phần → chặn, tồn không đổi", async () => {
    const f = await makeFixture();
    const doc = await receive(f, [{ lot: "P1", qty: 10, vnd: 100_000 }]);
    const p1 = await lot(f, "P1");
    const issue = await createDocument({ type: "ISSUE", fromId: f.mm.id, reason: "hỏng", lines: [{ variantId: f.variantId, batchId: p1.id, qty: 3 }] }, f.userId);
    await postDocument(issue.id, f.userId);
    await expect(reverseReceipt({ id: doc.id, reason: "sai" }, f.userId)).rejects.toThrow(/đã bán, chuyển hoặc xuất một phần.*lô P1: còn 7\/10/);
    expect(await balance(p1.id, f.mm.id)).toBe(7);
    expect(await prisma.stockDocument.count({ where: { reversalOfId: doc.id } })).toBe(0);
  });

  it("hàng đang giữ cho đơn → chặn (không lấy hàng đã giữ); huỷ đơn rồi đảo được", async () => {
    const f = await saleFixture([{ lot: "H1", expiryInDays: 400, qty: 4 }]);
    const doc = await prisma.stockDocument.findFirstOrThrow({ where: { type: "RECEIVE", status: "POSTED", lines: { some: { variantId: f.variantId } } } });
    const order = await createOrder(orderInput(f, 2), { userId: null });
    await expect(reverseReceipt({ id: doc.id, reason: "sai" }, f.userId)).rejects.toThrow(new RegExp(`giữ cho đơn ${order.code}`));
    await transitionOrder(order.id, "cancel", admin(f), { reason: "test" });
    await expect(reverseReceipt({ id: doc.id, reason: "sai", redo: false }, f.userId)).resolves.toMatchObject({ redo: null });
  });

  it("chỉ đảo phiếu NHẬP đã ghi sổ; lý do bắt buộc", async () => {
    const f = await makeFixture();
    const draft = await createDocument({ type: "RECEIVE", toId: f.mm.id, lines: [{ variantId: f.variantId, lotNo: "D1", unitCostVnd: 1000, qty: 1 }] }, f.userId);
    await expect(reverseReceipt({ id: draft.id, reason: "sai" }, f.userId)).rejects.toThrow(/Chỉ đảo được phiếu nhập đã ghi sổ/);
    await expect(reverseReceipt({ id: draft.id, reason: "" }, f.userId)).rejects.toThrow();
  });
});

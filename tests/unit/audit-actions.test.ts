import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import vi from "../../messages/admin.vi.json";

/**
 * P26 Đợt 3 — Nhật ký thao tác hiện tên hành động bằng chữ (AuditLog.actions.<mã, "." → "_">).
 * Mọi mã hành động viết cố định trong src/server phải có bản dịch, để trang nhật ký không lộ mã kỹ thuật.
 */
const root = path.resolve(import.meta.dirname, "../..");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
const TRANSITIONS = ["stockArrived", "confirmPrepayment", "stockArrivedPaid", "confirmPayment", "confirmCod", "ship", "complete", "cancel", "returned"];

describe("Nhật ký: mã hành động có bản dịch", () => {
  const text = files(path.join(root, "src/server")).map((p) => readFileSync(p, "utf8")).join("\n");
  const codes = new Set<string>(TRANSITIONS.map((n) => `order.${n}`));
  // Mọi chuỗi "nhóm.việc" nằm trên dòng có `action` hoặc `audit(` (gồm dạng điều kiện a ? "x.y" : "x.z").
  for (const line of text.split("\n")) {
    if (!/\baction\b|audit\(/.test(line) || /Setting\(/.test(line)) continue;
    for (const m of line.matchAll(/"([a-z]+\.[a-zA-Z_.-]+)"/g)) codes.add(m[1]);
  }
  codes.add("affiliate.approve"); // applications.ts: insertAffiliate(tx, …, "affiliate.approve")
  const actions = (vi as { AuditLog: { actions: Record<string, string> } }).AuditLog.actions;
  it("mọi mã có trong AuditLog.actions", () => {
    const missing = [...codes].filter((c) => !actions[c.replaceAll(".", "_")]);
    expect(missing).toEqual([]);
  });
});

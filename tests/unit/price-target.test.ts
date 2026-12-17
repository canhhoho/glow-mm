import { describe, expect, it } from "vitest";
import { priceMmkManual, priceVndManual, profitForTargetMmk, profitForTargetVnd } from "@/server/pricing/formula";

const RATES = [{ mmkPerVnd: "0.166667" }, { mmkPerVnd: 0, mmkPerUsd: "4200.00", vndPerUsd: "26350.00" }, { mmkPerVnd: "0.2" }];

describe("đề xuất #2: giá muốn bán → lãi (ngược công thức thủ công)", () => {
  it("kho nhập VN: tính xuôi lại ra đúng giá muốn bán (bội số làm tròn)", () => {
    for (const rate of RATES) {
      for (const purchaseVnd of [0, 85_000, 100_000, 1_234_567]) {
        for (const roundTo of [1, 100, 500]) {
          const base = priceVndManual({ ...rate, purchaseVnd, profitVnd: 0, shipMmk: 800, commissionMmk: 2_000, roundTo });
          for (const extra of [0, roundTo, 7 * roundTo, 100 * roundTo]) {
            const targetMmk = base + extra;
            const profitVnd = profitForTargetVnd({ ...rate, purchaseVnd, shipMmk: 800, commissionMmk: 2_000, targetMmk });
            expect(profitVnd).not.toBeNull();
            expect(priceVndManual({ ...rate, purchaseVnd, profitVnd: profitVnd!, shipMmk: 800, commissionMmk: 2_000, roundTo })).toBe(targetMmk);
          }
        }
      }
    }
  });
  it("ví dụ tài liệu: 100.000 VND, 6 VND/MMK, 800 + 2.000 → muốn bán 27.800 thì lãi 50.000", () => {
    const rate = { mmkPerVnd: 0, mmkPerUsd: "1.00", vndPerUsd: "6.00" };
    expect(profitForTargetVnd({ ...rate, purchaseVnd: 100_000, shipMmk: 800, commissionMmk: 2_000, targetMmk: 27_800 })).toBe(50_000);
  });
  it("giá muốn bán dưới giá vốn → null", () => {
    expect(profitForTargetVnd({ mmkPerVnd: "0.2", purchaseVnd: 100_000, shipMmk: 0, commissionMmk: 0, targetMmk: 19_000 })).toBeNull();
    expect(profitForTargetVnd({ mmkPerVnd: "0.2", purchaseVnd: 0, shipMmk: 500, commissionMmk: 500, targetMmk: 900 })).toBeNull();
    expect(profitForTargetVnd({ mmkPerVnd: "0.2", purchaseVnd: 10, shipMmk: 500, commissionMmk: 500, targetMmk: 1_000 })).toBeNull();
    expect(profitForTargetMmk({ purchaseMmk: 15_000, commissionMmk: 1_000, targetMmk: 15_500 })).toBeNull();
  });
  it("kho Myanmar: lãi = giá muốn bán − giá mua − CTV", () => {
    const profitMmk = profitForTargetMmk({ purchaseMmk: 15_000, commissionMmk: 1_000, targetMmk: 21_000 });
    expect(profitMmk).toBe(5_000);
    expect(priceMmkManual({ purchaseMmk: 15_000, profitMmk: profitMmk!, commissionMmk: 1_000, roundTo: 500 })).toBe(21_000);
  });
});

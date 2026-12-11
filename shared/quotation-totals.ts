// 견적 금액 계산의 단일 기준.
// 화면(견적 및 내역) · PDF · Excel · 이메일 첨부 · OneDrive 저장 · 인콰이어리 반영 · 프로젝트 전환이 모두 이 파일을 쓴다.
//
// quotations.discount_value 는 "마지막으로 가격을 저장한 시점의 할인 금액" 스냅샷이다.
// 품목을 지우거나 개정본으로 복사하면 스냅샷은 그대로 남아 낡으므로, 금액은 이렇게 정한다.
//  - 작성중(draft): 네고 입력(섹션 네고 %, 전체 네고 %/금액, 절사 단위)과 "현재 품목"으로 매번 다시 계산한다.
//  - 발송/수주(잠금): 이미 나간 문서가 바뀌면 안 되므로 스냅샷을 그대로 쓴다.
//    스냅샷은 잠그는 순간 서버가 quoteDiscountSnapshot()으로 다시 확정한다.
import { num } from "./fx";

export type TotalNegoType = "pct" | "amt";

export interface QuoteNego {
  categoryDiscounts: Record<string, number>; // 섹션(카테고리)별 네고 %
  totalNegoType: TotalNegoType;
  totalNegoValue: number; // % 또는 금액(원 / USD)
  truncUnit: number; // 절사 단위(원 / USD). 0 = 절사 없음
}

export interface QuoteLike {
  status?: string | null;
  currency?: string | null;
  baseRate?: string | number | null;
  discountType?: string | null;
  discountValue?: number | null;
  discountValueFx?: string | number | null;
  discountTruncUnit?: string | null;
  categoryDiscounts?: string | null;
}

export interface QuoteItemLike {
  amount?: number | null;
  amountFx?: string | number | null;
  category1?: string | null;
  category2?: string | null;
  isAdjustment?: boolean | null;
}

export interface QuoteTotals {
  usd: boolean;
  frozen: boolean; // true = 발송/수주 스냅샷 기준
  regularSubtotal: number;
  adjTotal: number;
  supplyAmount: number; // 공급가액 (품목 + 추가 항목)
  categoryNegoTotal: number; // 섹션 네고 합 (네고 입력 기준)
  totalNegoAmt: number; // 전체 네고 금액 (네고 입력 기준)
  discountBeforeTrunc: number; // 절사 전 할인액
  truncUnit: number; // 실제 적용한 절사 단위
  afterDiscount: number; // 최종 공급가액
  actualDiscount: number; // 공급가액 − 최종 공급가액 (절사 포함)
  tax: number;
  total: number;
  liveAfterDiscount: number; // 네고 입력으로 계산한 최종 공급가액 (잠긴 견적에서 스냅샷과 비교용)
}

export function isQuoteLocked(status: string | null | undefined): boolean {
  return status === "sent" || status === "accepted";
}

export function parseTruncUnit(v: string | number | null | undefined): number {
  const n = typeof v === "number" ? v : parseInt(v || "");
  return n > 0 ? n : 0;
}

// DB에 저장된 네고 입력 읽기. category_discounts JSON = { "FEEDER": 40, "__total_pct__": 10 | "__total_amt__": 500000 }
export function parseStoredNego(q: QuoteLike): QuoteNego {
  const usd = q.currency === "USD";
  let categoryDiscounts: Record<string, number> = {};
  let totalNegoType: TotalNegoType = "pct";
  let totalNegoValue = 0;
  if (q.categoryDiscounts == null) {
    // 네고 모델로 저장된 적 없는 옛 견적: 할인율(%)이나 할인 금액을 직접 저장했다 → 전체 네고로 읽는다
    const v = usd ? num(q.discountValueFx) : (q.discountValue || 0);
    if (v > 0) {
      totalNegoType = !usd && q.discountType === "percent" ? "pct" : "amt";
      totalNegoValue = v;
    }
  } else {
    try {
      const parsed = JSON.parse(q.categoryDiscounts || "{}") || {};
      const { __total_pct__, __total_amt__, ...rest } = parsed;
      categoryDiscounts = rest;
      if (__total_amt__ > 0) {
        totalNegoType = "amt";
        totalNegoValue = __total_amt__;
      } else {
        totalNegoValue = __total_pct__ || 0;
      }
    } catch {
      categoryDiscounts = {};
    }
  }
  // USD 견적은 한 번도 가격을 저장하지 않았으면 $10 절사가 기본
  const truncUnit = usd && q.discountValueFx == null ? 10 : parseTruncUnit(q.discountTruncUnit);
  return { categoryDiscounts, totalNegoType, totalNegoValue, truncUnit };
}

// 네고 입력 → category_discounts 컬럼에 넣을 JSON
export function serializeNego(nego: Pick<QuoteNego, "categoryDiscounts" | "totalNegoType" | "totalNegoValue">): string {
  const all: Record<string, number> = { ...nego.categoryDiscounts };
  if (nego.totalNegoValue > 0) {
    if (nego.totalNegoType === "pct") all.__total_pct__ = nego.totalNegoValue;
    else all.__total_amt__ = nego.totalNegoValue;
  }
  return JSON.stringify(all);
}

// nego를 넘기면(화면의 아직 저장 안 한 입력) 그 값으로, 생략하면 DB에 저장된 네고 입력으로 계산한다.
// 잠긴 견적은 nego와 무관하게 스냅샷 금액을 낸다.
export function computeQuoteTotals(q: QuoteLike, items: QuoteItemLike[], nego: QuoteNego = parseStoredNego(q)): QuoteTotals {
  const usd = q.currency === "USD";
  const rnd = (n: number) => (usd ? Math.round(n * 100) / 100 : Math.round(n));
  const amt = (i: QuoteItemLike) => (usd ? num(i.amountFx) : (i.amount || 0));

  const regularItems = items.filter(i => !i.isAdjustment);
  const adjustmentItems = items.filter(i => i.isAdjustment);
  const regularSubtotal = rnd(regularItems.reduce((s, i) => s + amt(i), 0));
  const adjTotal = rnd(adjustmentItems.reduce((s, i) => s + amt(i), 0));
  const supplyAmount = rnd(regularSubtotal + adjTotal);

  // 섹션 네고: 카테고리 소계 × % (추가 항목은 대상 아님)
  const catSubtotals = new Map<string, number>();
  for (const item of regularItems) {
    const cat = item.category1 || item.category2 || "기타";
    catSubtotals.set(cat, (catSubtotals.get(cat) || 0) + amt(item));
  }
  let categoryNegoTotal = 0;
  catSubtotals.forEach((subtotal, cat) => {
    const pct = num(nego.categoryDiscounts[cat]);
    if (pct > 0) categoryNegoTotal += rnd(subtotal * pct / 100);
  });
  categoryNegoTotal = rnd(categoryNegoTotal);
  const afterCategoryNego = rnd(supplyAmount - categoryNegoTotal);

  // 전체 네고: 섹션 네고를 뺀 금액 × %, 또는 금액 그대로
  const totalNegoAmt = !(nego.totalNegoValue > 0)
    ? 0
    : nego.totalNegoType === "pct" ? rnd(afterCategoryNego * nego.totalNegoValue / 100) : rnd(nego.totalNegoValue);

  const afterAllNego = rnd(afterCategoryNego - totalNegoAmt);
  const liveAfterDiscount = nego.truncUnit > 0
    ? Math.floor((afterAllNego + 1e-9) / nego.truncUnit) * nego.truncUnit
    : afterAllNego;

  const frozen = isQuoteLocked(q.status);
  let afterDiscount = liveAfterDiscount;
  let discountBeforeTrunc = rnd(categoryNegoTotal + totalNegoAmt);
  let truncUnit = nego.truncUnit;
  if (frozen) {
    // 발송 당시 출력과 같은 식: 저장된 할인(금액 또는 옛 % 방식)을 빼고, 할인이 있을 때만 절사.
    // USD 스냅샷(discount_value_fx)은 절사까지 포함한 금액이라 다시 절사하지 않는다.
    const dVal = usd ? num(q.discountValueFx) : (q.discountValue || 0);
    const dAmt = dVal > 0 ? ((q.discountType || "amount") === "percent" ? Math.round(supplyAmount * dVal / 100) : dVal) : 0;
    truncUnit = usd ? 0 : parseTruncUnit(q.discountTruncUnit);
    afterDiscount = usd ? rnd(supplyAmount - dAmt) : supplyAmount - dAmt;
    if (truncUnit > 0 && dAmt > 0) afterDiscount = Math.floor(afterDiscount / truncUnit) * truncUnit;
    discountBeforeTrunc = dAmt;
  }

  const actualDiscount = rnd(supplyAmount - afterDiscount);
  const tax = usd ? 0 : Math.round(afterDiscount * 0.1);
  const total = rnd(afterDiscount + tax);

  return {
    usd, frozen, regularSubtotal, adjTotal, supplyAmount, categoryNegoTotal, totalNegoAmt,
    discountBeforeTrunc, truncUnit, afterDiscount, actualDiscount, tax, total, liveAfterDiscount,
  };
}

// 할인 스냅샷(가격 저장 · 발송/수주로 잠글 때 DB에 쓰는 값). 항상 네고 입력으로 새로 계산한다.
// USD 견적: discountValue 에는 기준환율 원화 환산액, discountValueFx 에 USD 금액.
export function quoteDiscountSnapshot(q: QuoteLike, items: QuoteItemLike[], nego: QuoteNego = parseStoredNego(q)) {
  const t = computeQuoteTotals({ ...q, status: "draft" }, items, nego);
  const discountKrw = t.usd ? Math.round(t.actualDiscount * num(q.baseRate)) : t.actualDiscount;
  return {
    discountType: "amount" as const,
    discountValue: discountKrw,
    adjustmentAmount: -discountKrw,
    discountValueFx: t.usd ? t.actualDiscount : null,
  };
}

// 원화 기준 최종 공급가액 — 인콰이어리 판매가(lastQuoteSales) · 프로젝트 전환 총액.
// USD 견적은 품목 원화 환산액 합 − 할인 원화 환산액.
export function quoteFinalKrw(q: QuoteLike, items: QuoteItemLike[]): number {
  const t = computeQuoteTotals(q, items);
  if (!t.usd) return t.afterDiscount;
  const supplyKrw = items.reduce((s, i) => s + (i.amount || 0), 0);
  const discountKrw = t.frozen ? (q.discountValue || 0) : Math.round(t.actualDiscount * num(q.baseRate));
  return supplyKrw - discountKrw;
}

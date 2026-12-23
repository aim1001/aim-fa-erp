// AI 비서 견적 초안의 값과 계산. 카드(화면)와 저장 API가 같은 함수를 쓴다.
// 금액 규칙은 견적 화면·PDF와 같은 shared/quotation-totals.ts가 기준이다.
import { computeQuoteTotals, type QuoteNego, type QuoteTotals } from "./quotation-totals";

export type QuoteDraftItem = {
  itemCode: string | null;
  itemName: string;
  spec: string | null;
  quantity: number;
  unitPrice: number; // 음수 = 할인 줄(isAdjustment)
  costPrice: number;
  category1: string | null;
  category2: string | null;
  isAdjustment: boolean;
};

export type QuoteDraftState = {
  inquiryId: string;
  quoteName: string;
  quoteDate: string;
  deliveryDays: number | null;
  notes: string;
  nego: QuoteNego;
  items: QuoteDraftItem[];
};

export const TRUNC_UNITS = [0, 1000, 10000, 100000, 1000000];

export const lineAmount = (i: Pick<QuoteDraftItem, "quantity" | "unitPrice">) => (i.quantity || 0) * (i.unitPrice || 0);
export const sectionOf = (i: Pick<QuoteDraftItem, "category1" | "category2">) => i.category1 || i.category2 || "기타";

export function draftTotals(s: Pick<QuoteDraftState, "items" | "nego">): QuoteTotals & { cost: number; margin: number } {
  const t = computeQuoteTotals({ status: "draft", currency: "KRW" }, s.items.map((i) => ({ ...i, amount: lineAmount(i) })), s.nego);
  const cost = s.items.reduce((sum, i) => sum + (i.costPrice || 0) * (i.quantity || 0), 0);
  return { ...t, cost, margin: t.afterDiscount - cost };
}

/** 저장할 수 없는 이유. 비어 있으면 저장 가능 */
export function draftProblems(s: QuoteDraftState): string[] {
  const out: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.quoteDate) || Number.isNaN(Date.parse(s.quoteDate))) out.push("견적일자를 입력하세요.");
  if (!s.items.some((i) => !i.isAdjustment)) out.push("품목이 없습니다.");
  if (s.items.some((i) => !i.itemName.trim())) out.push("품목명이 빈 줄이 있습니다.");
  if (s.items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1)) out.push("수량은 1 이상이어야 합니다.");
  if (s.items.some((i) => !i.isAdjustment && i.unitPrice < 0)) out.push("단가가 음수인 품목이 있습니다.");
  if (s.nego.totalNegoType === "pct" && s.nego.totalNegoValue > 100) out.push("네고는 100%를 넘을 수 없습니다.");
  if (out.length === 0 && draftTotals(s).afterDiscount <= 0) out.push("최종 공급가액이 0원 이하입니다.");
  return out;
}

/** 화면의 [새 견적서]와 같은 번호 규칙: Q-26-112, 그다음부터 -r1, -r2 … */
export function nextQuoteNumber(inquiry: { year: number | null; inquiryNumber: string | null }, existing: string[]): string {
  const base = `Q-${String(inquiry.year ?? "").slice(-2)}-${inquiry.inquiryNumber?.replace(/^.*?(E?\d+)$/, "$1") || "0"}`;
  if (existing.length === 0) return base;
  const maxRev = existing.reduce((m, n) => Math.max(m, parseInt(n.match(/-r(\d+)$/)?.[1] ?? "0", 10)), 0);
  return `${base}-r${maxRev + 1}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

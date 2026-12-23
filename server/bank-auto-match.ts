// 은행 입금 ↔ 매출계산서 자동 연결 규칙 (순수 함수, DB 접근 없음)
//
// 자동으로 붙이는 것은 "틀릴 여지가 없는" 경우뿐이다. 나머지는 미연결로 남겨 사람이 고른다.
//  1. 입금자명과 계산서 상호가 맞는다 (법인격 표기·공백 무시, 한쪽이 다른 쪽을 포함)
//  2. 발행된 계산서이고, 입금일이 발행일 14일 전 ~ 180일 후 사이다
//  3. 금액이 계산서의 남은 금액과 정확히 같다.
//     아직 아무것도 안 들어온 계산서면 공급가액과 정확히 같아도 된다(부가세 별도 입금).
//  4. 후보를 두 단계로 찾는다.
//     1순위 = 아직 덜 받은 계산서: 남은 금액 = 합계 − max(연결된 입금, 완료 수금).
//             후보가 여러 건이면 모두 같은 거래처일 때만 발행일이 가장 이른 것에 붙인다.
//     2순위 = 수금기록은 완료인데 은행 입금이 안 붙은 계산서(근거 보강): 남은 금액 = 합계 − 연결된 입금.
//             후보가 정확히 1건일 때만 붙인다.
// 한 번의 실행 안에서도 붙인 금액을 바로 반영하므로 한 계산서에 금액을 넘겨 붙지 않는다.
//
// 예전 규칙(이름 + 금액 ±20%, 날짜·기연결 금액 무시)은 분할 입금으로 남아 있던 옛 입금을
// 은행 엑셀을 올릴 때마다 다시 시도하다가 새 계산서에 잘못 붙였다(2026-12 점검).

export const DEPOSIT_EARLY_DAYS = 14;
export const DEPOSIT_LATE_DAYS = 180;

export interface DepositTx {
  id: string;
  txDate: string;
  counterparty: string;
  creditAmount: number;
}

export interface MatchInvoice {
  id: string;
  customerId: string | null;
  companyName: string;
  issueDate: string;
  totalAmount: number;
  supplyAmount: number | null;
  // 이 계산서에 이미 연결된 은행 입금 합계(계산서 직접 연결 + 수금기록을 거친 연결)
  bankLinked: number;
  // 이 계산서의 완료 수금(payments status='completed') 합계
  paidCompleted: number;
}

export type DepositRule = "잔액일치" | "공급가일치";

export interface DepositMatch {
  txId: string;
  invoiceId: string;
  rule: DepositRule;
  // true = 수금기록은 이미 완료였고 은행 근거만 붙인 경우(2순위)
  evidenceOnly: boolean;
}

// 은행 입금자명 ↔ 계산서 상호 비교용. 거래처 중복 판정용 normalizeCompanyName과는 다르다.
export function normalizeBankName(s: string | null | undefined): string {
  return (s || "").replace(/주식회사|유한회사|\(주\)|\(유\)|㈜|\s/g, "").toLowerCase();
}

function toDay(date: string): number {
  return Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86400000);
}

export function depositInWindow(txDate: string, issueDate: string | null | undefined): boolean {
  if (!txDate || !issueDate) return false;
  const diff = toDay(txDate) - toDay(issueDate);
  if (Number.isNaN(diff)) return false;
  return diff >= -DEPOSIT_EARLY_DAYS && diff <= DEPOSIT_LATE_DAYS;
}

function nameMatches(counterparty: string, companyName: string): boolean {
  if (counterparty.length < 2 || companyName.length < 2) return false;
  return counterparty.includes(companyName) || companyName.includes(counterparty);
}

export function planDepositMatches(txs: DepositTx[], invoices: MatchInvoice[]): DepositMatch[] {
  const linked = new Map(invoices.map(inv => [inv.id, inv.bankLinked || 0]));
  const names = new Map(invoices.map(inv => [inv.id, normalizeBankName(inv.companyName)]));
  const bank = (inv: MatchInvoice) => linked.get(inv.id) || 0;
  const collected = (inv: MatchInvoice) => Math.max(bank(inv), inv.paidCompleted || 0);
  const ordered = [...txs].sort((a, b) => a.txDate.localeCompare(b.txDate) || a.id.localeCompare(b.id));
  const matches: DepositMatch[] = [];

  for (const tx of ordered) {
    const amount = tx.creditAmount;
    const cp = normalizeBankName(tx.counterparty);
    if (!(amount > 0) || cp.length < 2) continue;

    const open = invoices.filter(inv =>
      inv.totalAmount > 0 &&
      inv.totalAmount - bank(inv) > 0 &&
      depositInWindow(tx.txDate, inv.issueDate) &&
      nameMatches(cp, names.get(inv.id) || "")
    );
    if (open.length === 0) continue;

    const isSupply = (inv: MatchInvoice) =>
      !!inv.supplyAmount && inv.supplyAmount < inv.totalAmount && inv.supplyAmount === amount;
    // 2순위 대상: 수금기록이 은행 연결보다 앞서 있는 계산서
    const paidAhead = (inv: MatchInvoice) => collected(inv) > bank(inv);

    const tiers: { list: MatchInvoice[]; rule: DepositRule; evidenceOnly: boolean }[] = [
      { list: open.filter(inv => inv.totalAmount - collected(inv) === amount), rule: "잔액일치", evidenceOnly: false },
      { list: open.filter(inv => collected(inv) === 0 && isSupply(inv)), rule: "공급가일치", evidenceOnly: false },
      { list: open.filter(inv => paidAhead(inv) && inv.totalAmount - bank(inv) === amount), rule: "잔액일치", evidenceOnly: true },
      { list: open.filter(inv => paidAhead(inv) && bank(inv) === 0 && isSupply(inv)), rule: "공급가일치", evidenceOnly: true },
    ];
    const tier = tiers.find(t => t.list.length > 0);
    if (!tier) continue;

    let pick = tier.list[0];
    if (tier.list.length > 1) {
      if (tier.evidenceOnly) continue;
      const customerId = pick.customerId;
      if (!customerId || tier.list.some(inv => inv.customerId !== customerId)) continue;
      pick = [...tier.list].sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.id.localeCompare(b.id))[0];
    }

    linked.set(pick.id, bank(pick) + amount);
    matches.push({ txId: tx.id, invoiceId: pick.id, rule: tier.rule, evidenceOnly: tier.evidenceOnly });
  }
  return matches;
}

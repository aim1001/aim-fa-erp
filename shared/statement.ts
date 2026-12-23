// 거래명세표 계산 규칙. 작성 화면(미리 계산)과 서버(저장 전 검증)가 같은 함수를 쓴다.
// 금액은 모두 원화 정수, VAT 별도.

export type StatementStageKey = "deposit" | "mid" | "final";
export type RowDisplay = "show" | "hide" | "omit"; // 적기 / 금액 숨김 / 빼기(적지 않지만 납품한 것으로 기록)

/** GET /api/statements/source — 프로젝트에서 끌어온 원본 */
export type StatementSource = {
  projects: Array<{
    id: string;
    number: string;
    description: string | null;
    folderName: string | null;
    hasFolder: boolean;
    total: number;
    previous: number; // 이미 만든 명세표 금액 합
  }>;
  customer: { id: string | null; name: string; address: string | null; phone: string | null };
  contacts: Array<{ name: string; email: string }>;
  stages: Array<{ key: StatementStageKey; name: string; ratio: number | null; supply: number }>;
  items: Array<{
    id: string;
    projectId: string;
    projectNumber: string;
    name: string;
    spec: string | null;
    quantity: number;
    delivered: number;
    unitPrice: number;
  }>;
  itemsFrom: "project" | "quotation" | "none" | "mixed";
  previous: Array<{ id: string; date: string; amount: number; summary: string }>;
  mergeable: Array<{ id: string; number: string; description: string | null; total: number }>;
};

export type StatementRow = {
  key: string;
  projectId: string | null;
  sourceItemId: string | null; // 직접 입력한 줄은 null
  name: string;
  spec: string;
  ordered: number; // 프로젝트 수량(직접 입력은 0)
  delivered: number; // 이미 납품
  qty: number; // 이번 수량. 0 = 나중에
  unitPrice: number;
  display: RowDisplay;
  bundle: string | null;
};

export type StatementBundle = { key: string; name: string; spec: string; qty: number; net: boolean };

export type StatementState = {
  projectIds: string[];
  date: string;
  workName: string;
  workNo: string;
  customer: { name: string; address: string; phone: string };
  mode: "items" | "stage";
  stage: StatementStageKey | null;
  stageName: string; // 단계 금액일 때 품목에 적을 이름
  stageSpec: string; // 예: "중도금 30%"
  amount: number;
  amountAuto: boolean; // 사용자가 금액을 직접 고치기 전까지는 품목 선택에 맞춰 따라간다
  rows: StatementRow[];
  bundles: StatementBundle[];
};

export type PrintLine = {
  name: string;
  spec?: string | null;
  quantity?: number | null;
  unitPrice?: number | null;
  amount: number | null; // null = 금액 숨김
};

export const STATEMENT_VAT = (supply: number) => Math.round(supply * 0.1);
export const NEGO = "NEGO";

export const remainingOf = (r: Pick<StatementRow, "ordered" | "delivered">) => Math.max(0, r.ordered - r.delivered);
/** 이번에 납품하는 줄인가(빼기 포함) */
const delivering = (r: StatementRow) => r.qty > 0 && (r.sourceItemId === null || remainingOf(r) > 0);
/** 명세표에 적히는 줄인가 */
const printed = (r: StatementRow) => delivering(r) && r.display !== "omit";
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export type StatementCalc = {
  lines: PrintLine[];
  listed: number; // NEGO를 뺀 적은 품목 합
  nego: number; // 0 이하
  gap: number; // 적은 품목 합이 이번 금액보다 모자란 만큼(0이어야 저장 가능)
};

export function computeStatement(s: StatementState): StatementCalc {
  if (s.mode === "stage") {
    return {
      lines: [{ name: s.stageName, spec: s.stageSpec || null, quantity: 1, unitPrice: s.amount, amount: s.amount }],
      listed: s.amount,
      nego: 0,
      gap: 0,
    };
  }
  const lines: PrintLine[] = [];
  const seen = new Set<string>();
  const inBundle = (key: string) => s.rows.filter((r) => r.bundle === key && printed(r));
  const active = s.bundles.filter((b) => inBundle(b.key).length > 0);
  const loose = sum(s.rows.filter((r) => printed(r) && !r.bundle && r.display === "show").map((r) => r.qty * r.unitPrice));

  for (const r of s.rows) {
    if (!printed(r)) continue;
    const b = r.bundle ? active.find((x) => x.key === r.bundle) : undefined;
    if (b) {
      if (seen.has(b.key)) continue;
      seen.add(b.key);
      let amount = sum(inBundle(b.key).map((x) => x.qty * x.unitPrice));
      // 묶음이 하나일 때만 "네고 포함": 나머지를 뺀 이번 금액을 그대로 묶음 금액으로 적는다
      if (b.net && active.length === 1 && s.amount - loose > 0) amount = s.amount - loose;
      const qty = Math.max(1, b.qty);
      // 수량으로 나누어떨어지지 않으면 단가는 비워 둔다(수량×단가가 금액과 달라 보이지 않게)
      lines.push({ name: b.name, spec: b.spec || null, quantity: qty, unitPrice: amount % qty === 0 ? amount / qty : null, amount });
    } else if (r.display === "hide") {
      lines.push({ name: r.name, spec: r.spec || null, quantity: r.qty, unitPrice: null, amount: null });
    } else {
      lines.push({ name: r.name, spec: r.spec || null, quantity: r.qty, unitPrice: r.unitPrice, amount: r.qty * r.unitPrice });
    }
  }
  const listed = sum(lines.map((l) => l.amount ?? 0));
  const diff = s.amount - listed;
  if (diff < 0) lines.push({ name: NEGO, amount: diff });
  return { lines, listed, nego: Math.min(0, diff), gap: Math.max(0, diff) };
}

/** 품목 선택에 맞는 기본 금액: 전부 납품이면 남은 계약금액, 일부면 고른 품목의 정가 합(남은 계약금액을 넘지 않게) */
export function suggestAmount(s: StatementState, left: number): number {
  const later = s.rows.some((r) => r.sourceItemId !== null && remainingOf(r) > r.qty);
  if (!later && left > 0) return left;
  const picked = sum(s.rows.filter((r) => delivering(r) && r.display !== "omit").map((r) => r.qty * r.unitPrice));
  return left > 0 ? Math.min(picked, left) : picked;
}

export const leftOf = (src: StatementSource) => sum(src.projects.map((p) => p.total - p.previous));

export function stageSpecOf(st: StatementSource["stages"][number] | undefined): string {
  if (!st) return "";
  return st.ratio ? `${st.name} ${st.ratio}%` : st.name;
}

export function initialState(src: StatementSource, today: string): StatementState {
  const left = leftOf(src);
  const rows: StatementRow[] = src.items.map((i) => ({
    key: i.id,
    projectId: i.projectId,
    sourceItemId: i.id,
    name: i.name,
    spec: i.spec ?? "",
    ordered: i.quantity,
    delivered: i.delivered,
    qty: Math.max(0, i.quantity - i.delivered),
    unitPrice: i.unitPrice,
    display: "show",
    bundle: null,
  }));
  // ERP 품목도 견적도 없는 프로젝트: 프로젝트 이름으로 한 줄을 만들어 두고 고치게 한다
  if (rows.length === 0) {
    for (const p of src.projects) {
      const amount = Math.max(0, p.total - p.previous);
      rows.push(typedRow({ projectId: p.id, name: p.description || "", qty: 1, unitPrice: amount, key: `new-${p.id}` }));
    }
  }
  const state: StatementState = {
    projectIds: src.projects.map((p) => p.id),
    date: today,
    workName: "",
    workNo: "",
    customer: { name: src.customer.name, address: src.customer.address ?? "", phone: src.customer.phone ?? "" },
    mode: "items",
    stage: null,
    stageName: src.projects[0]?.description || (rows.length > 1 ? `${rows[0].name} 외` : rows[0]?.name) || "",
    stageSpec: "",
    amount: Math.max(0, left),
    amountAuto: true,
    rows,
    bundles: [],
  };
  return { ...state, amount: suggestAmount(state, left) };
}

/** AI 비서 초안처럼 전에 만든 상태를 최신 남은 수량에 맞춘다. 없어진 품목은 뺀다. */
export function refreshState(s: StatementState, src: StatementSource): StatementState {
  const byId = new Map(src.items.map((i) => [i.id, i]));
  const rows = s.rows
    .filter((r) => r.sourceItemId === null || byId.has(r.sourceItemId))
    .map((r) => {
      const i = r.sourceItemId ? byId.get(r.sourceItemId) : undefined;
      return i ? { ...r, ordered: i.quantity, delivered: i.delivered, qty: Math.min(r.qty, Math.max(0, i.quantity - i.delivered)) } : r;
    });
  return { ...s, rows };
}

export function typedRow(p: Partial<StatementRow> & { key: string }): StatementRow {
  return { projectId: null, sourceItemId: null, name: "", spec: "", ordered: 0, delivered: 0, qty: 1, unitPrice: 0, display: "show", bundle: null, ...p };
}

/** 저장할 수 없는 이유. 비어 있으면 저장 가능 */
export function statementProblems(s: StatementState): string[] {
  const out: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date) || Number.isNaN(Date.parse(s.date))) out.push("거래일자를 입력하세요.");
  if (!s.customer.name.trim()) out.push("공급받는자 이름을 입력하세요.");
  if (!Number.isInteger(s.amount) || s.amount <= 0) out.push("이번 명세표 금액이 없습니다.");
  if (s.mode === "stage") {
    if (!s.stage) out.push("단계를 고르세요.");
    if (!s.stageName.trim()) out.push("품목에 적을 이름을 입력하세요.");
    return out;
  }
  const { lines, gap } = computeStatement(s);
  if (lines.filter((l) => l.name !== NEGO || l.quantity != null).length === 0) out.push("이번에 납품할 품목이 없습니다.");
  if (lines.some((l) => !l.name.trim())) out.push("품목 이름이 빈 줄이 있습니다.");
  if (gap > 0) out.push(`적은 품목의 합이 이번 금액보다 ${gap.toLocaleString("ko-KR")}원 적습니다.`);
  return out;
}

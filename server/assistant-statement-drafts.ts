// AI 비서 초안 도구: 거래명세표.
// 여기서는 아무것도 저장하지 않는다. 프로젝트 품목·남은 수량을 읽어 '제안 카드' 데이터를 만들 뿐이고,
// 저장·메일은 사용자가 카드에서 작성 화면을 열어 버튼으로 실행한다(server/statements.ts).
import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { readOnly } from "./assistant-reports";
import { companyKey, findCompanies } from "./company-match";
import { loadStatementSource } from "./statements";
import {
  computeStatement, initialState, leftOf, remainingOf, stageSpecOf, statementProblems, suggestAmount, typedRow,
  type PrintLine, type StatementSource, type StatementState,
} from "@shared/statement";

const todayKst = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const won = (n: number) => n.toLocaleString("ko-KR");
const intOf = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));

type Candidate = { project_number: string; customer: string; description: string | null; total: number; date: string | null };

async function findProjects(c: PoolClient, input: any): Promise<{ ids: string[] } | { candidates: Candidate[]; message: string }> {
  const rows = (await c.query(
    `SELECT id, project_number, customer_name, description, total_amount, registration_date, status FROM projects
     WHERE COALESCE(currency, 'KRW') = 'KRW' AND COALESCE(region, 'domestic') <> 'overseas'
     ORDER BY year DESC NULLS LAST, registration_date DESC NULLS LAST`,
  )).rows;
  const brief = (p: any): Candidate => ({
    project_number: p.project_number, customer: p.customer_name, description: p.description, total: Number(p.total_amount) || 0, date: p.registration_date,
  });
  const numbers: string[] = (Array.isArray(input?.project_numbers) ? input.project_numbers : []).map(str).filter(Boolean);
  const ck = companyKey(str(input?.customer));

  if (numbers.length) {
    const ids: string[] = [];
    for (const n of numbers) {
      let hit = rows.filter((p) => p.project_number === n);
      if (hit.length > 1 && ck) hit = hit.filter((p) => companyKey(p.customer_name).includes(ck));
      if (hit.length === 0) return { candidates: [], message: `프로젝트 '${n}'을(를) 찾지 못했습니다(해외 프로젝트는 거래명세표를 만들지 않습니다). 번호를 확인해 달라고 하세요.` };
      if (hit.length > 1) return { candidates: hit.map(brief), message: `번호 '${n}'인 프로젝트가 ${hit.length}건입니다. 고객사를 물어보고 customer로 함께 넘기세요.` };
      ids.push(hit[0].id);
    }
    return { ids: Array.from(new Set(ids)) };
  }

  if (!ck) throw new Error("project_numbers 또는 customer가 필요합니다.");
  const kw = str(input?.keyword).toLowerCase();
  let hit = rows.filter((p) => companyKey(p.customer_name).includes(ck));
  if (hit.length === 0) {
    const near = await findCompanies(c, str(input.customer), "고객사", 6);
    return { candidates: [], message: `'${input.customer}'의 프로젝트가 없습니다. 비슷한 고객사: ${near.map((x) => x.name).join(", ") || "없음"}. 임의로 고르지 말고 사용자에게 확인하세요.` };
  }
  if (kw) {
    const narrowed = hit.filter((p) => String(p.description ?? "").toLowerCase().includes(kw));
    if (narrowed.length) hit = narrowed;
  }
  if (hit.length === 1) return { ids: [hit[0].id] };
  return { candidates: hit.slice(0, 10).map(brief), message: `해당하는 프로젝트가 ${hit.length}건입니다. 어느 프로젝트인지 사용자에게 물어보세요.` };
}

const itemList = (src: StatementSource) =>
  src.items.map((i, k) => ({
    no: k + 1,
    ...(src.projects.length > 1 ? { project: i.projectNumber } : {}),
    name: i.name,
    spec: i.spec,
    ordered: i.quantity,
    remaining: Math.max(0, i.quantity - i.delivered),
    unit_price: i.unitPrice,
  }));

/** 도구 statement_items: 명세표에 적을 품목과 번호, 남은 수량 */
export async function statementItems(input: any) {
  return readOnly(async (c) => {
    const found = await findProjects(c, input);
    if (!("ids" in found)) return found;
    const src = await loadStatementSource(c, found.ids);
    return {
      projects: src.projects.map((p) => ({ project_number: p.number, description: p.description, contract_amount: p.total, already_stated: p.previous })),
      customer: src.customer.name,
      stages: src.stages.map((s) => ({ key: s.key, label: stageSpecOf(s), supply: s.supply })),
      previous_statements: src.previous.map(({ date, amount, summary }) => ({ date, amount, summary })),
      items_from: { project: "프로젝트 품목", quotation: "연결된 견적서 품목", none: "품목 없음 — extra_items로 직접 적어야 함", mixed: "일부 프로젝트에 품목 없음" }[src.itemsFrom],
      items: itemList(src),
      note: "금액은 VAT 별도. ERP에서 만든 명세표만 반영된 남은 수량이다. 예전에 엑셀로 만든 명세표는 모른다.",
    };
  });
}

export type StatementDraft = {
  kind: "statement";
  id: string;
  createdAt: string;
  projects: Array<{ id: string; number: string; description: string | null; total: number; previous: number }>;
  state: StatementState;
  lines: PrintLine[];
  later: string[]; // 이번에 납품하지 않는 품목
  warnings: string[];
};

/** 도구 draft_statement */
export async function draftStatement(input: any): Promise<{ proposal: StatementDraft; note: string } | { candidates: Candidate[]; message: string }> {
  return readOnly(async (c) => {
    const found = await findProjects(c, input);
    if (!("ids" in found)) return found;
    const src = await loadStatementSource(c, found.ids);
    const left = leftOf(src);
    const warnings: string[] = [];
    const date = isDate(input?.date) ? input.date : todayKst();
    let state = initialState(src, date);
    state.workName = str(input?.work_name);
    state.workNo = str(input?.work_no);
    const amount = intOf(input?.amount);

    if (input?.stage) {
      const st = src.stages.find((x) => x.key === input.stage);
      if (!st) throw new Error(`이 프로젝트에 '${input.stage}' 단계가 없습니다. 있는 단계: ${src.stages.map((x) => `${x.key}(${stageSpecOf(x)})`).join(", ") || "없음"}`);
      state = {
        ...state, mode: "stage", stage: st.key, stageSpec: stageSpecOf(st), stageName: str(input?.stage_item_name) || state.stageName,
        amount: amount || st.supply, amountAuto: false,
      };
    } else {
      const max = src.items.length;
      const nos = (v: unknown, label: string): Set<number> => {
        const list = (Array.isArray(v) ? v : []).map(Number);
        const bad = list.find((n) => !Number.isInteger(n) || n < 1 || n > max);
        if (bad !== undefined) throw new Error(`${label}의 품목 번호 ${bad}이(가) 없습니다. statement_items의 no(1~${max})를 쓰세요.`);
        return new Set(list);
      };
      const only = Array.isArray(input?.only_items) && input.only_items.length ? (input.only_items as any[]) : null;
      const onlyNos = only ? nos(only.map((x) => x?.no), "only_items") : null;
      const later = nos(input?.later_items, "later_items");
      const omit = nos(input?.omit_items, "omit_items");
      const hide = nos(input?.hide_price_items, "hide_price_items");

      // 품목이 없어 자동으로 만든 줄은 직접 적은 품목이 있으면 대신한다
      const extra = (Array.isArray(input?.extra_items) ? input.extra_items : []).filter((x: any) => str(x?.name));
      // 합친 명세표에서 어느 프로젝트 것인지 모르면 비워 둔다(첫 프로젝트로 넘겨짚지 않음)
      const projectOf = (x: any) =>
        src.projects.length === 1 ? src.projects[0].id : (src.projects.find((p) => p.number === str(x?.project_number))?.id ?? null);
      let rows = extra.length ? state.rows.filter((r) => r.sourceItemId !== null) : state.rows;
      rows = rows.map((r) => {
        const no = src.items.findIndex((i) => i.id === r.sourceItemId) + 1;
        if (no === 0) return r;
        let qty = r.qty;
        if (onlyNos) {
          const want = only!.find((x) => Number(x?.no) === no);
          qty = want ? (want.quantity == null ? r.qty : intOf(want.quantity)) : 0;
          if (qty > r.qty) {
            warnings.push(`'${r.name}'은(는) ${r.qty}개만 남아 ${qty}개 대신 ${r.qty}개로 넣었습니다.`);
            qty = r.qty;
          }
        }
        if (later.has(no)) qty = 0;
        return { ...r, qty, display: omit.has(no) ? "omit" : hide.has(no) ? "hide" : "show" };
      });
      rows.push(
        ...extra.map((x: any, i: number) =>
          typedRow({ key: `ai-${i}`, projectId: projectOf(x), name: str(x.name), spec: str(x.spec), qty: Math.max(1, intOf(x.quantity) || 1), unitPrice: intOf(x.unit_price) }),
        ),
      );

      const bundles: StatementState["bundles"] = [];
      for (const [i, b] of (Array.isArray(input?.bundles) ? input.bundles : []).entries()) {
        const set = nos(b?.items, "bundles");
        const key = `ai-b${i}`;
        let count = 0;
        rows = rows.map((r) => {
          const no = src.items.findIndex((x) => x.id === r.sourceItemId) + 1;
          if (r.qty === 0 || r.bundle || r.display === "omit" || (set.size > 0 && !set.has(no))) return r;
          count++;
          return { ...r, bundle: key, display: "show" as const };
        });
        if (count) bundles.push({ key, name: str(b?.name) || "묶음", spec: str(b?.spec), qty: Math.max(1, intOf(b?.quantity) || 1), net: true });
      }
      if (bundles.length > 1) bundles.forEach((b) => (b.net = false));
      state = { ...state, rows, bundles };
      state.amount = amount || suggestAmount(state, left);
      state.amountAuto = !amount;
      const partial = rows.some((r) => r.sourceItemId && remainingOf(r) > r.qty);
      if (!amount && partial) warnings.push(`금액을 말하지 않아 고른 품목의 정가 합 ${won(state.amount)}원으로 넣었습니다. 네고가 있으면 금액을 고쳐 주세요.`);
      if (src.itemsFrom !== "project" && !extra.length) {
        warnings.push(src.itemsFrom === "quotation" ? "프로젝트에 품목이 없어 연결된 견적서의 품목을 가져왔습니다." : "ERP에 품목이 없는 프로젝트가 있어 프로젝트 이름으로 한 줄을 적었습니다. 품목을 확인해 주세요.");
      }
    }

    const total = src.projects.reduce((t, p) => t + p.total, 0);
    if (total > 0 && state.amount > left) warnings.push(`지금까지 만든 명세표와 합치면 계약금액보다 ${won(state.amount - left)}원 많습니다.`);
    warnings.push(...statementProblems(state));

    return {
      proposal: {
        kind: "statement",
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        projects: src.projects.map(({ id, number, description, total: t, previous }) => ({ id, number, description, total: t, previous })),
        state,
        lines: computeStatement(state).lines,
        later: state.mode === "items" ? state.rows.filter((r) => r.sourceItemId && remainingOf(r) > r.qty).map((r) => `${r.name} ${remainingOf(r) - r.qty}개`) : [],
        warnings,
      },
      note:
        "초안 카드를 화면에 띄웠다. 아직 저장되지 않았다. 사용자가 카드의 [열어서 확인·저장]을 눌러 작성 화면에서 고치고 저장하며, 메일은 저장 후 [메일 보내기]로 직접 보낸다. " +
        "답변은 짧게: 프로젝트·고객사, 이번 금액(VAT 별도), 나중에 납품할 품목이 있으면 그 요약, warnings. 저장·발송됐다고 말하지 않는다.",
    };
  });
}

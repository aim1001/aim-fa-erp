// AI 비서 전용 집계 도구: 미수금·미발행 계산서.
// 합계·판정은 여기서 계산한다(모델이 직접 더하면 틀린다). 규칙은 수금관리 화면(/api/receivables, receivables-tab)과 같다.
import type { PoolClient } from "pg";
import { pool } from "./db";
import { normalizeCompanyName } from "@shared/company-name";

export async function readOnly<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const conn = await pool.connect();
  try {
    await conn.query("BEGIN READ ONLY");
    await conn.query("SET LOCAL statement_timeout = '8s'");
    return await fn(conn);
  } finally {
    await conn.query("ROLLBACK").catch(() => {});
    conn.release();
  }
}

const num = (v: unknown) => Number(v ?? 0) || 0;
const todayKst = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from.slice(0, 10) + "T00:00:00Z")) / 86_400_000);
const PROJECT_NO = /\b(\d{2}-\d{2,3})\b/;

type Inv = {
  id: string;
  company: string;
  custKey: string;
  invoiceNumber: string | null;
  issueDate: string | null;
  plannedIssueDate: string | null;
  writeDate: string | null;
  stage: string;
  item: string;
  supply: number;
  tax: number;
  total: number;
  status: string;
  projectId: string | null;
  projectNumber: string | null;
  bank: number;
  bankCount: number;
  records: number;
  nextPlanned: string | null;
  collected: number;
};

type Proj = { id: string; number: string; customer: string; custKey: string; supply: number; krw: boolean };

async function loadData() {
  return readOnly(async (c) => {
    const inv = await c.query(`
      SELECT si.id, si.company_name, si.invoice_number, si.issue_date, si.planned_issue_date, si.write_date,
             si.invoice_stage, si.item, si.supply_amount, si.tax_amount, si.total_amount, si.status,
             si.project_id, p.project_number,
             COALESCE(b.amt, 0) AS bank_amt, COALESCE(b.n, 0) AS bank_n,
             COALESCE(pa.amt, 0) AS rec_amt, pl.next_date
      FROM sales_invoices si
      LEFT JOIN projects p ON p.id = si.project_id
      LEFT JOIN (SELECT matched_sales_invoice_id AS id, SUM(credit_amount) AS amt, COUNT(*) AS n
                 FROM bank_transactions WHERE matched_sales_invoice_id IS NOT NULL GROUP BY 1) b ON b.id = si.id
      LEFT JOIN (SELECT sales_invoice_id AS id, SUM(COALESCE(NULLIF(actual_amount, 0), amount)) AS amt
                 FROM payments WHERE type = 'income' AND status = 'completed' AND sales_invoice_id IS NOT NULL
                 GROUP BY 1) pa ON pa.id = si.id
      LEFT JOIN (SELECT sales_invoice_id AS id, MIN(planned_date) AS next_date
                 FROM payments WHERE type = 'income' AND status <> 'completed'
                   AND sales_invoice_id IS NOT NULL AND planned_date IS NOT NULL
                 GROUP BY 1) pl ON pl.id = si.id`);
    const proj = await c.query(`SELECT id, project_number, customer_name, total_amount, currency FROM projects`);

    const invoices: Inv[] = inv.rows.map((r: any) => {
      const total = num(r.total_amount);
      const bank = num(r.bank_amt);
      const records = num(r.rec_amt);
      const recorded = Math.max(bank, records);
      return {
        id: r.id,
        company: r.company_name ?? "",
        custKey: normalizeCompanyName(r.company_name) || "(거래처 없음)",
        invoiceNumber: r.invoice_number,
        issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : null,
        plannedIssueDate: r.planned_issue_date ? String(r.planned_issue_date).slice(0, 10) : null,
        writeDate: r.write_date ? String(r.write_date).slice(0, 10) : null,
        stage: r.invoice_stage ?? "",
        item: r.item ?? "",
        supply: num(r.supply_amount),
        tax: num(r.tax_amount),
        total,
        status: r.status ?? "",
        projectId: r.project_id,
        projectNumber: r.project_number,
        bank,
        bankCount: num(r.bank_n),
        records,
        nextPlanned: r.next_date ? String(r.next_date).slice(0, 10) : null,
        // routes.ts invoiceCollected와 같은 규칙
        collected: r.status === "paid" ? Math.max(recorded, total) : recorded,
      };
    });
    const projects: Proj[] = proj.rows.map((r: any) => ({
      id: r.id,
      number: r.project_number ?? "",
      customer: r.customer_name ?? "",
      custKey: normalizeCompanyName(r.customer_name),
      supply: num(r.total_amount),
      krw: !r.currency || /^(krw|won|원)$/i.test(String(r.currency)),
    }));
    return { invoices, projects };
  });
}

function matchesFilter(inv: Inv, input: any): boolean {
  const cust = typeof input?.customer === "string" ? normalizeCompanyName(input.customer) : "";
  if (cust && !inv.custKey.includes(cust)) return false;
  const pno = typeof input?.project_number === "string" ? input.project_number.trim() : "";
  if (pno && inv.projectNumber !== pno && !(inv.item || "").includes(pno)) return false;
  if (Number.isInteger(input?.year)) {
    const d = inv.writeDate || inv.issueDate || inv.plannedIssueDate;
    if (!d || Number(d.slice(0, 4)) !== input.year) return false;
  }
  return true;
}

function label(inv: Inv) {
  return `${inv.issueDate ?? inv.plannedIssueDate ?? "날짜없음"} ${inv.company} ${inv.projectNumber ?? "프로젝트없음"} ${inv.stage || "단계없음"} ${inv.total.toLocaleString()}원`;
}

// ───────────────────────── 미수금 ─────────────────────────

export async function receivablesReport(input: any) {
  const today = todayKst();
  const { invoices } = await loadData();
  const all = invoices.filter((i) => matchesFilter(i, input));
  const issued = all.filter((i) => i.issueDate);

  const billed = issued.reduce((s, i) => s + i.total, 0);
  const collectedAll = all.reduce((s, i) => s + i.collected, 0);

  // 같은 프로젝트(없으면 같은 거래처)의 발행분끼리 묶어 수정(음수) 계산서 상계 후보를 찾는다
  const groupKey = (i: Inv) => i.projectId ?? `c:${i.custKey}`;
  const negatives = issued.filter((i) => i.total < 0);

  const open = issued
    .filter((i) => i.status !== "paid" && i.total - i.collected > 0)
    .sort((a, b) => a.issueDate!.localeCompare(b.issueDate!));

  const openRows = open.map((i) => {
    const outstanding = i.total - i.collected;
    const flags: string[] = [];
    if (i.collected > 0 && Math.abs(outstanding - i.tax) <= 10) flags.push("부가세만 미입금(공급가만 입금)");
    else if (i.collected > 0) flags.push("부분 입금");
    if (!i.projectId) flags.push("프로젝트 미연결");
    if (!i.invoiceNumber) flags.push("승인번호 없음");
    const neg = negatives.find((n) => groupKey(n) === groupKey(i) && Math.abs(n.total + i.total) <= 10);
    if (neg) flags.push(`수정(음수)계산서 ${neg.total.toLocaleString()}원(${neg.issueDate})과 상계 대상일 수 있음 — 취소 후 재발행이면 둘 중 하나만 실제 미수`);
    const twins = issued.filter(
      (o) => o.id !== i.id && o.total === i.total && o.issueDate === i.issueDate && groupKey(o) === groupKey(i),
    );
    if (twins.length) flags.push(`같은 날 같은 금액 계산서 ${twins.length + 1}건`);
    if (i.bank > 0 && i.records > 0 && Math.abs(i.bank - i.records) >= 1000)
      flags.push(`은행매칭 ${i.bank.toLocaleString()} ≠ 수금기록 ${i.records.toLocaleString()}`);
    return {
      issue_date: i.issueDate,
      days_since_issue: daysBetween(i.issueDate!, today),
      company: i.company,
      project: i.projectNumber,
      stage: i.stage || null,
      total: i.total,
      collected: i.collected,
      outstanding,
      next_planned_collection: i.nextPlanned,
      flags,
    };
  });

  // 음수(수정) 계산서 1건은 같은 그룹·같은 금액의 미수 계산서 1건만 상계한다(취소 후 재발행 가정)
  const usedOpen = new Set<string>();
  let offsetByNegatives = 0;
  for (const n of negatives) {
    const target = open.find((o) => !usedOpen.has(o.id) && groupKey(o) === groupKey(n) && Math.abs(o.total + n.total) <= 10);
    if (target) {
      usedOpen.add(target.id);
      offsetByNegatives += Math.min(-n.total, target.total - target.collected);
    }
  }

  const overCollected = issued
    .filter((i) => i.total >= 0 && i.collected > i.total)
    .map((i) => ({
      issue_date: i.issueDate,
      company: i.company,
      project: i.projectNumber,
      stage: i.stage || null,
      total: i.total,
      collected: i.collected,
      excess: i.collected - i.total,
      bank_matched: i.bank,
      bank_tx_count: i.bankCount,
      payment_records: i.records,
      note:
        i.bankCount > 1 && i.bank > i.total
          ? "은행 입금 여러 건이 이 계산서 하나에 매칭됨 — 다른 계산서 입금이 잘못 붙었을 가능성"
          : "수금액이 계산서 총액보다 큼",
    }))
    .sort((a, b) => b.excess - a.excess);

  const negativeRows = negatives.map((n) => {
    const pair = issued.filter((o) => o.id !== n.id && groupKey(o) === groupKey(n) && Math.abs(o.total + n.total) <= 10);
    return {
      issue_date: n.issueDate,
      company: n.company,
      project: n.projectNumber,
      total: n.total,
      offsets: pair.map(label),
    };
  });

  const collectedBeforeIssue = all
    .filter((i) => !i.issueDate && i.collected > 0)
    .map((i) => ({ planned_issue_date: i.plannedIssueDate, company: i.company, project: i.projectNumber, stage: i.stage, total: i.total, collected: i.collected }));

  // 거래처별: 화면과 같은 순액(발행 합계 − 수금 합계, 과입금·음수 계산서 포함)과 미수 건 합계를 같이 준다
  const byCust = new Map<string, { names: Map<string, number>; billed: number; collected: number; openCount: number; openGross: number; oldest: string | null }>();
  for (const i of all) {
    const e = byCust.get(i.custKey) ?? { names: new Map(), billed: 0, collected: 0, openCount: 0, openGross: 0, oldest: null };
    e.names.set(i.company, (e.names.get(i.company) ?? 0) + 1);
    if (i.issueDate) e.billed += i.total;
    e.collected += i.collected;
    byCust.set(i.custKey, e);
  }
  for (const i of open) {
    const e = byCust.get(i.custKey)!;
    e.openCount++;
    e.openGross += i.total - i.collected;
    if (!e.oldest || i.issueDate! < e.oldest) e.oldest = i.issueDate;
  }
  const byCustomer = Array.from(byCust.values())
    .map((e) => ({
      company: Array.from(e.names.entries()).sort((a, b) => b[1] - a[1])[0][0],
      name_variants: e.names.size > 1 ? Array.from(e.names.keys()) : undefined,
      open_count: e.openCount,
      open_outstanding: e.openGross,
      net_outstanding: e.billed - e.collected,
      oldest_open_issue_date: e.oldest,
    }))
    .filter((e) => e.open_count > 0 || e.net_outstanding !== 0)
    .sort((a, b) => b.open_outstanding - a.open_outstanding || b.net_outstanding - a.net_outstanding);

  const aging = { "0-30일": 0, "31-60일": 0, "61-90일": 0, "91일+": 0 };
  for (const r of openRows) {
    const k = r.days_since_issue <= 30 ? "0-30일" : r.days_since_issue <= 60 ? "31-60일" : r.days_since_issue <= 90 ? "61-90일" : "91일+";
    aging[k] += r.outstanding;
  }

  const LIMIT = 60;
  return {
    today,
    rules:
      "발행된 계산서(issue_date 있음)만 미수 대상. 계산서별 수금액 = max(은행 매칭 입금, 완료 수금기록), status=paid면 총액 전액. " +
      "open_outstanding_total = 미수가 남은 계산서들의 미수 합계(수금관리 화면에서 '미수금만'을 켰을 때의 미수금). " +
      "adjusted_open_outstanding = 그중 같은 프로젝트·같은 금액의 음수(수정)계산서로 상계되는 분을 뺀 값 — '실제 받을 돈'으로는 이 값을 먼저 제시하고 상계 근거를 밝힌다. " +
      "screen_default_view_net = 발행 합계 − 수금 합계(화면 기본 보기의 미수금 카드). 과거 취소·재발행 계산서의 paid 처리, 과입금·과매칭까지 섞여 음수가 될 수 있어 미수 금액으로 쓰지 않는다. 합계는 이 숫자들을 그대로 쓴다.",
    filter: { customer: input?.customer ?? null, project_number: input?.project_number ?? null, year: input?.year ?? null },
    summary: {
      issued_invoice_count: issued.length,
      billed_total: billed,
      collected_total: collectedAll,
      open_invoice_count: open.length,
      open_outstanding_total: openRows.reduce((s, r) => s + r.outstanding, 0),
      offset_by_negative_invoices: offsetByNegatives,
      adjusted_open_outstanding: openRows.reduce((s, r) => s + r.outstanding, 0) - offsetByNegatives,
      screen_default_view_net: billed - collectedAll,
      over_collected_count: overCollected.length,
      over_collected_total: overCollected.reduce((s, r) => s + r.excess, 0),
      negative_invoice_count: negatives.length,
      negative_invoice_total: negatives.reduce((s, n) => s + n.total, 0),
      collected_before_issue_total: collectedBeforeIssue.reduce((s, r) => s + r.collected, 0),
      aging_open_outstanding: aging,
    },
    open_invoices: openRows.slice(0, LIMIT),
    open_invoices_truncated: openRows.length > LIMIT ? openRows.length - LIMIT : 0,
    by_customer: byCustomer.slice(0, 40),
    over_collected: overCollected.slice(0, 30),
    negative_invoices: negativeRows.slice(0, 30),
    collected_before_issue: collectedBeforeIssue.slice(0, 30),
  };
}

// ───────────────────────── 미발행 계산서 ─────────────────────────

export async function unissuedInvoicesReport(input: any) {
  const today = todayKst();
  const { invoices, projects } = await loadData();
  const projById = new Map(projects.map((p) => [p.id, p]));
  const projByNo = new Map(projects.map((p) => [p.number, p]));

  // 프로젝트 미연결 예정분은 품목 텍스트의 "26-35" 같은 번호로 프로젝트를 추정
  const projectOf = (i: Inv): { proj: Proj | null; inferred: boolean; conflict?: Proj } => {
    if (i.projectId) return { proj: projById.get(i.projectId) ?? null, inferred: false };
    const m = (i.item || "").match(PROJECT_NO);
    const p = m ? projByNo.get(m[1]) ?? null : null;
    // 번호는 맞는데 거래처가 다르면(번호 충돌) 그 프로젝트 소속으로 보지 않는다
    if (p && p.custKey && p.custKey !== i.custKey) return { proj: null, inferred: true, conflict: p };
    return { proj: p, inferred: true };
  };

  const unissued = invoices.filter((i) => !i.issueDate && matchesFilter(i, input));
  const rows = unissued
    .map((i) => {
      const { proj, conflict } = projectOf(i);
      const flags: string[] = [];
      const days = i.plannedIssueDate ? daysBetween(i.plannedIssueDate, today) : null;
      if (!i.plannedIssueDate) flags.push("발행 예정일 없음");
      else if (days! > 0) flags.push(`예정일 ${days}일 지남`);
      if (!i.projectId) {
        if (conflict) flags.push(`프로젝트 미연결 + 번호 충돌: 품목의 ${conflict.number}은 '${conflict.customer}' 프로젝트`);
        else if (!proj) flags.push("프로젝트 미연결(번호로도 못 찾음)");
        else flags.push(`프로젝트 미연결(품목 번호로 ${proj.number} 추정)`);
      }
      const sameProject = (o: Inv) => {
        const op = projectOf(o).proj;
        return !!proj && !!op && op.id === proj.id;
      };
      if (proj && i.stage) {
        const issuedSame = invoices.filter((o) => o.issueDate && o.total > 0 && o.stage === i.stage && sameProject(o));
        for (const o of issuedSame) {
          const ratio = o.total ? i.total / o.total : 0;
          flags.push(
            `같은 단계 발행분 있음(${o.issueDate} ${o.total.toLocaleString()}원${Math.abs(ratio - 1) > 0.005 ? `, 이 예정분은 그 ${ratio.toFixed(2)}배` : ", 같은 금액"})`,
          );
        }
        const dupPlanned = invoices.filter((o) => o.id !== i.id && !o.issueDate && o.stage === i.stage && sameProject(o));
        if (dupPlanned.length) flags.push(`같은 단계 예정분이 ${dupPlanned.length + 1}건`);
      }
      if (i.collected > 0) flags.push(`입금 ${i.collected.toLocaleString()}원 완료됐는데 미발행`);
      return {
        planned_issue_date: i.plannedIssueDate,
        days_overdue: days,
        company: i.company,
        project: i.projectNumber ?? (proj ? `${proj.number}(추정·미연결)` : null),
        stage: i.stage || null,
        item: i.item || null,
        supply: i.supply,
        total: i.total,
        collected: i.collected,
        flags,
        _projId: proj?.id ?? null,
      };
    })
    .sort((a, b) => (a.planned_issue_date ?? "9999").localeCompare(b.planned_issue_date ?? "9999"));

  // 프로젝트별 계약(공급가) 대비 계산서(발행+예정) 공급가 합계 — 예정분이 남아 있는 프로젝트만
  const projIds = Array.from(new Set(rows.map((r) => r._projId).filter(Boolean))) as string[];
  const contractCheck = projIds
    .map((pid) => {
      const p = projById.get(pid)!;
      const linked = invoices.filter((o) => projectOf(o).proj?.id === pid && o.total > 0);
      const neg = invoices.filter((o) => projectOf(o).proj?.id === pid && o.total < 0);
      const issuedSupply = linked.filter((o) => o.issueDate).reduce((s, o) => s + o.supply, 0) + neg.reduce((s, o) => s + o.supply, 0);
      const plannedSupply = linked.filter((o) => !o.issueDate).reduce((s, o) => s + o.supply, 0);
      const diff = issuedSupply + plannedSupply - p.supply;
      return {
        project: p.number,
        customer: p.customer,
        contract_supply: p.supply,
        issued_supply: issuedSupply,
        planned_supply: plannedSupply,
        diff_vs_contract: diff,
        judgement: !p.krw
          ? "외화 프로젝트 — 비교 생략"
          : Math.abs(diff) < 1000
            ? "계약과 일치"
            : diff > 0
              ? "계약보다 계산서(발행+예정)가 많음 — 예정분 중복·옛 금액 잔존 또는 추가건 확인"
              : "계약보다 계산서가 적음 — 예정분 누락 확인",
      };
    })
    .sort((a, b) => Math.abs(b.diff_vs_contract) - Math.abs(a.diff_vs_contract));

  // 계약보다 계산서가 많은 프로젝트의 예정분에도 표시(목록만 보고 '정상'으로 오해하지 않게)
  for (const cc of contractCheck) {
    if (cc.judgement.startsWith("계약보다 계산서(발행+예정)가 많음")) {
      for (const r of rows.filter((x) => x._projId && projById.get(x._projId)?.number === cc.project))
        r.flags.push(`프로젝트 계약 초과: 발행+예정 공급가 ${(cc.issued_supply + cc.planned_supply).toLocaleString()} > 계약 ${cc.contract_supply.toLocaleString()}`);
    }
  }

  const overdue = rows.filter((r) => (r.days_overdue ?? 0) > 0);
  const in30 = rows.filter((r) => r.days_overdue !== null && r.days_overdue <= 0 && r.days_overdue >= -30);
  const needsCleanup = rows.filter((r) => r.flags.some((f) => /미연결|충돌|같은 단계|입금|계약 초과/.test(f)));
  const sum = (xs: typeof rows) => xs.reduce((s, r) => s + r.total, 0);

  return {
    today,
    rules:
      "미발행 = issue_date 없는 매출계산서(프로젝트 전환 때 자동 생성된 예정분). 금액은 부가세 포함 total 기준, contract_check만 공급가 기준. " +
      "프로젝트 미연결 예정분은 품목 텍스트의 번호로 프로젝트를 추정했다. 합계는 이 숫자를 그대로 쓴다.",
    filter: { customer: input?.customer ?? null, project_number: input?.project_number ?? null, year: input?.year ?? null },
    summary: {
      unissued_count: rows.length,
      unissued_total: sum(rows),
      overdue_count: overdue.length,
      overdue_total: sum(overdue),
      due_within_30d_count: in30.length,
      due_within_30d_total: sum(in30),
      needs_cleanup_count: needsCleanup.length,
      needs_cleanup_total: sum(needsCleanup),
      overdue_excluding_cleanup_count: overdue.filter((r) => !needsCleanup.includes(r)).length,
      overdue_excluding_cleanup_total: sum(overdue.filter((r) => !needsCleanup.includes(r))),
    },
    unissued: rows.slice(0, 80).map(({ _projId, ...r }) => r),
    unissued_truncated: rows.length > 80 ? rows.length - 80 : 0,
    contract_check: contractCheck.slice(0, 40),
  };
}

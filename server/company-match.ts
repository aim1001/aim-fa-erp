// 업체명 유사 매칭: "선우하이텍" → "선우하이테크"처럼 정확히 같지 않은 이름의 후보를 찾는다.
// 거래처 목록(vendors/customers)과, 발주서·계산서·프로젝트·인콰이어리에 실제로 쓰인 이름을 함께 본다.
// 고르는 건 사용자다 — 여기서는 점수순 후보만 만든다.
import type { PoolClient } from "pg";
import { normalizeCompanyName } from "@shared/company-name";

export type CompanyKind = "매입처" | "고객사" | "전체";

export type CompanyCandidate = {
  name: string; // 실제 표기
  kind: "매입처" | "고객사" | "미등록";
  id: string | null; // 거래처 목록 id (등록된 경우)
  score: number; // 0~1, 1 = 법인격·공백 무시하고 같은 이름
  usage: Record<string, number>; // 어디에 몇 번 쓰였는지 (발주서·매입계산서·매출계산서·프로젝트·인콰이어리)
};

// 비교용 키: (주)/㈜/주식회사 제거 + 소문자 + 한글·영문·숫자만
export function companyKey(name: string | null | undefined): string {
  return normalizeCompanyName(name ?? "").toLowerCase().replace(/[^0-9a-z가-힣]/g, "");
}

// 한글 음절을 자모로 풀어 "텍"(ㅌㅔㄱ)과 "테크"(ㅌㅔㅋㅡ)처럼 받침·음절 차이도 비슷하게 본다.
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = ["", ..."ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ".split("")];
function jamo(s: string): string {
  let out = "";
  for (const ch of s) {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code < 0 || code > 11171) {
      out += ch;
      continue;
    }
    out += CHO[Math.floor(code / 588)] + JUNG[Math.floor((code % 588) / 28)] + JONG[code % 28];
  }
  return out;
}

function grams(s: string, n: number): string[] {
  if (s.length <= n) return [s];
  const g: string[] = [];
  for (let i = 0; i + n <= s.length; i++) g.push(s.slice(i, i + n));
  return g;
}

function dice(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const rest = [...b];
  let hit = 0;
  for (const x of a) {
    const i = rest.indexOf(x);
    if (i >= 0) {
      hit++;
      rest.splice(i, 1);
    }
  }
  return (2 * hit) / (a.length + b.length);
}

export function nameSimilarity(a: string, b: string): number {
  const ka = companyKey(a);
  const kb = companyKey(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const contains = ka.includes(kb) || kb.includes(ka) ? 0.85 : 0;
  return Math.max(contains, dice(grams(ka, 2), grams(kb, 2)), dice(grams(jamo(ka), 3), grams(jamo(kb), 3)));
}

const MIN_SCORE = 0.5;

/** AI 비서 find_company 도구 결과 */
export async function companyLookup(c: PoolClient, name: string, kind: CompanyKind = "전체") {
  const candidates = await findCompanies(c, name, kind);
  const exact = candidates.filter((x) => x.score === 1);
  return {
    query: name,
    exact_match: exact.length === 1 ? exact[0].name : null,
    candidates,
    note:
      exact.length === 1
        ? "같은 이름이 있습니다. 이 표기로 진행하세요."
        : candidates.length
          ? "정확히 같은 이름이 없습니다. 임의로 고르지 말고 후보를 보여준 뒤 답변 마지막 줄에 [업체 선택] 후보1 | 후보2 형식으로 붙여 사용자가 고르게 하세요."
          : "비슷한 이름도 없습니다. 사용자에게 정확한 업체명을 물어보세요.",
  };
}

const sum = (xs: number[]) => xs.reduce((s, n) => s + n, 0);

/** AI 비서 vendor_profile 도구: 매입처 요약 또는 키워드로 매입처 찾기 */
export async function vendorProfile(c: PoolClient, input: { vendor?: string; keyword?: string }) {
  const vendorQ = String(input?.vendor ?? "").trim();
  const keyword = String(input?.keyword ?? "").trim();

  if (keyword && !vendorQ) {
    const rows = (await c.query(
      `SELECT po.id, po.order_number, po.order_date, po.vendor, po.description,
              string_agg(DISTINCT poi.item_name || COALESCE(' ' || NULLIF(poi.spec, ''), ''), ' / ') AS items
       FROM purchase_orders po
       LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
       WHERE po.description ILIKE '%' || $1 || '%'
          OR EXISTS (SELECT 1 FROM purchase_order_items x WHERE x.purchase_order_id = po.id
                     AND (x.item_name ILIKE '%' || $1 || '%' OR x.spec ILIKE '%' || $1 || '%'))
       GROUP BY po.id
       ORDER BY po.order_date DESC NULLS LAST`,
      [keyword],
    )).rows;
    const byVendor = new Map<string, { vendor: string; orders: number; last_order_date: string | null; examples: string[] }>();
    for (const r of rows) {
      const key = companyKey(r.vendor) || "(매입처 없음)";
      let g = byVendor.get(key);
      if (!g) byVendor.set(key, (g = { vendor: r.vendor || "(매입처 없음)", orders: 0, last_order_date: null, examples: [] }));
      g.orders++;
      if (r.order_date && (!g.last_order_date || r.order_date > g.last_order_date)) g.last_order_date = r.order_date;
      if (g.examples.length < 5)
        g.examples.push(`${r.order_number ?? ""} ${r.order_date ?? "날짜없음"} ${r.description ?? ""}${r.items ? ` [${String(r.items).slice(0, 120)}]` : ""}`.trim());
    }
    return {
      keyword,
      total_orders: rows.length,
      vendors: Array.from(byVendor.values()).sort((a, b) => b.orders - a.orders).slice(0, 15),
    };
  }

  if (!vendorQ) throw new Error("vendor 또는 keyword가 필요합니다.");
  const key = companyKey(vendorQ);
  const reg = (await c.query(
    `SELECT id, company_name, memo, business_type, default_payment_terms, contact_name, contact_email, phone FROM vendors`,
  )).rows.find((x: any) => companyKey(x.company_name) === key);
  const orders = (await c.query(
    `SELECT id, order_number, order_date, vendor, vendor_id, description, total_amount FROM purchase_orders`,
  )).rows.filter((x: any) => companyKey(x.vendor) === key || (reg && x.vendor_id === reg.id));
  if (!reg && orders.length === 0) {
    return { vendor: vendorQ, found: false, ...(await companyLookup(c, vendorQ, "매입처")) };
  }
  const items = orders.length
    ? (await c.query(
        `SELECT item_name, spec, quantity, unit_price, purchase_order_id FROM purchase_order_items
         WHERE purchase_order_id = ANY($1) AND COALESCE(is_adjustment, false) = false AND unit_price > 0`,
        [orders.map((o: any) => o.id)],
      )).rows
    : [];
  const dateOf = new Map(orders.map((o: any) => [o.id, o.order_date as string | null]));
  const top = new Map<string, { item: string; lines: number; total_qty: number; last_unit_price: number; last_date: string | null }>();
  for (const it of items) {
    const label = `${String(it.item_name ?? "").trim()}${it.spec ? ` ${String(it.spec).trim()}` : ""}`;
    let t = top.get(label);
    if (!t) top.set(label, (t = { item: label, lines: 0, total_qty: 0, last_unit_price: 0, last_date: null }));
    t.lines++;
    t.total_qty += Number(it.quantity) || 0;
    const d = dateOf.get(it.purchase_order_id) ?? null;
    if (!t.last_date || (d && d > t.last_date)) [t.last_date, t.last_unit_price] = [d, Number(it.unit_price) || 0];
  }
  const dates = orders.map((o: any) => o.order_date).filter(Boolean).sort();
  const recent = [...orders].sort((a: any, b: any) => String(b.order_date ?? "").localeCompare(String(a.order_date ?? ""))).slice(0, 12);
  return {
    vendor: reg?.company_name ?? orders[0]?.vendor ?? vendorQ,
    found: true,
    registered: reg
      ? { memo: reg.memo, business_type: reg.business_type, default_payment_terms: reg.default_payment_terms, contact_name: reg.contact_name, has_email: !!reg.contact_email }
      : null,
    orders: orders.length,
    first_order_date: dates[0] ?? null,
    last_order_date: dates[dates.length - 1] ?? null,
    total_amount: sum(orders.map((o: any) => Number(o.total_amount) || 0)),
    top_items: Array.from(top.values()).sort((a, b) => b.lines - a.lines).slice(0, 15),
    recent_orders: recent.map((o: any) => ({ order_number: o.order_number, order_date: o.order_date, description: o.description, total_amount: o.total_amount })),
    note: "업체가 하는 일은 top_items·recent_orders 설명으로 추정한 것입니다. 추정이라고 밝히세요.",
  };
}

/** 이름 후보 찾기. kind=매입처면 매입처·매입 쪽 사용처만, 고객사면 고객사·매출 쪽만 본다. */
export async function findCompanies(
  c: PoolClient,
  query: string,
  kind: CompanyKind = "전체",
  limit = 8,
): Promise<CompanyCandidate[]> {
  const q = String(query ?? "").trim();
  if (!companyKey(q)) return [];
  const wantVendor = kind !== "고객사";
  const wantCustomer = kind !== "매입처";

  const parts: string[] = [];
  if (wantVendor)
    parts.push(
      `SELECT company_name AS name, '매입처' AS kind, id, NULL AS src FROM vendors`,
      `SELECT vendor, NULL, NULL, '발주서' FROM purchase_orders WHERE COALESCE(vendor, '') <> ''`,
      `SELECT company_name, NULL, NULL, '매입계산서' FROM purchase_invoices WHERE COALESCE(company_name, '') <> ''`,
    );
  if (wantCustomer)
    parts.push(
      `SELECT company_name AS name, '고객사' AS kind, id, NULL AS src FROM customers`,
      `SELECT company_name, NULL, NULL, '매출계산서' FROM sales_invoices WHERE COALESCE(company_name, '') <> ''`,
      `SELECT customer_name, NULL, NULL, '프로젝트' FROM projects WHERE COALESCE(customer_name, '') <> ''`,
      `SELECT customer_name, NULL, NULL, '인콰이어리' FROM inquiries WHERE COALESCE(customer_name, '') <> ''`,
    );
  const rows = (await c.query(
    `SELECT name, kind, MAX(id) AS id, src, COUNT(*)::int AS n
     FROM (${parts.join(" UNION ALL ")}) t GROUP BY name, kind, src`,
  )).rows as Array<{ name: string; kind: string | null; id: string | null; src: string | null; n: number }>;

  // 같은 회사(키가 같은 표기)는 한 후보로 묶는다. 대표 표기 = 거래처 목록 표기 > 가장 많이 쓰인 표기
  const groups = new Map<string, { names: Map<string, number>; reg: { name: string; kind: string; id: string } | null; usage: Record<string, number> }>();
  for (const r of rows) {
    const key = companyKey(r.name);
    if (!key) continue;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { names: new Map(), reg: null, usage: {} }));
    if (r.kind && r.id) {
      if (!g.reg || r.kind === (kind === "고객사" ? "고객사" : "매입처")) g.reg = { name: r.name, kind: r.kind, id: r.id };
    } else if (r.src) {
      g.usage[r.src] = (g.usage[r.src] ?? 0) + r.n;
      g.names.set(r.name, (g.names.get(r.name) ?? 0) + r.n);
    }
  }

  const out: CompanyCandidate[] = [];
  for (const [key, g] of Array.from(groups.entries())) {
    const display = g.reg?.name ?? Array.from(g.names.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!display) continue;
    const score = Math.max(nameSimilarity(q, display), nameSimilarity(q, key));
    if (score < MIN_SCORE) continue;
    out.push({
      name: display,
      kind: (g.reg?.kind as CompanyCandidate["kind"]) ?? "미등록",
      id: g.reg?.id ?? null,
      score: Math.round(score * 100) / 100,
      usage: g.usage,
    });
  }
  const used = (x: CompanyCandidate) => Object.values(x.usage).reduce((s, n) => s + n, 0);
  return out.sort((a, b) => b.score - a.score || used(b) - used(a)).slice(0, limit);
}

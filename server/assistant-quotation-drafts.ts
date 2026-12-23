// AI 비서 초안 도구: 견적서.
// 여기서는 아무것도 저장하지 않는다. 인콰이어리·지난 견적·판매품목을 읽어 '제안 카드' 데이터를 만들 뿐이고,
// 저장은 카드의 버튼(server/quotation-create.ts), 메일은 기존 견적 메일 API를 사용자가 직접 실행한다.
import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { readOnly } from "./assistant-reports";
import { nameSimilarity } from "./company-match";
import { computeQuoteTotals, parseStoredNego, type QuoteNego } from "@shared/quotation-totals";
import { draftProblems, draftTotals, nextQuoteNumber, sectionOf, TRUNC_UNITS, type QuoteDraftItem, type QuoteDraftState } from "@shared/quotation-draft";

const todayKst = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => Number(v ?? 0) || 0;
const intOf = (v: unknown) => Math.round(Number(v) || 0);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const won = (n: number) => n.toLocaleString("ko-KR");
const DEFAULT_SECTIONS = ["FEEDER", "VISION SYSTEM", "ROBOT", "SERVICE"];

// ───────────────────────── 인콰이어리 찾기 ─────────────────────────

const INQ_SQL = `
  SELECT i.id, i.inquiry_number, i.year, i.customer_id, i.customer_name, i.product_info, i.status, i.region,
         i.product_width, i.product_depth, i.product_height, i.material, i.supply_speed,
         i.snapshot_company_name, i.snapshot_contact_name, i.snapshot_email,
         (SELECT COUNT(*)::int FROM quotations q WHERE q.inquiry_id = i.id) AS quotes
  FROM inquiries i`;
const inqBrief = (r: any) => ({ inquiry_number: r.inquiry_number, customer: r.customer_name, product: r.product_info, status: r.status, quotes: r.quotes });

type Found = { inquiry: any } | { candidates: ReturnType<typeof inqBrief>[]; message: string };

async function findInquiry(c: PoolClient, input: any): Promise<Found> {
  const number = str(input?.inquiry_number);
  const customer = str(input?.customer);
  const kw = str(input?.keyword).toLowerCase().replace(/\s+/g, "");
  if (!number && !customer) throw new Error("inquiry_number 또는 customer가 필요합니다.");

  let hit: any[];
  if (number) {
    const full = /^\d+$/.test(number) ? `${todayKst().slice(2, 4)}-${number}` : number;
    hit = (await c.query(`${INQ_SQL} WHERE lower(i.inquiry_number) = lower($1) ORDER BY i.created_at DESC NULLS LAST`, [full])).rows;
    if (hit.length === 0) return { candidates: [], message: `인콰이어리 '${full}'이(가) 없습니다. 번호를 확인해 달라고 하세요.` };
    if (hit.length > 1 && customer) {
      const same = hit.filter((r) => nameSimilarity(customer, r.customer_name ?? "") >= 0.6);
      if (same.length) hit = same;
    }
    if (hit.length > 1) return { candidates: hit.map(inqBrief), message: `번호 '${full}'이(가) ${hit.length}건입니다. 고객사를 물어보고 customer로 함께 넘기세요.` };
    return { inquiry: hit[0] };
  }

  const rows = (await c.query(`${INQ_SQL} ORDER BY i.created_at DESC NULLS LAST`)).rows;
  const scored = rows.map((r) => ({ r, s: nameSimilarity(customer, r.customer_name ?? "") })).filter((x) => x.s >= 0.6);
  const best = Math.max(0, ...scored.map((x) => x.s));
  hit = scored.filter((x) => (best >= 0.999 ? x.s >= 0.999 : true)).map((x) => x.r);
  if (kw) {
    const narrowed = hit.filter((r) => String(r.product_info ?? "").toLowerCase().replace(/\s+/g, "").includes(kw));
    if (narrowed.length) hit = narrowed;
  }
  if (hit.length === 0) {
    return { candidates: [], message: `'${customer}'의 인콰이어리가 없습니다. 견적서는 인콰이어리에 붙으므로, 먼저 인콰이어리를 등록해야 한다고 안내하고 draft_inquiry로 등록 카드를 만들지 물어보세요.` };
  }
  const open = hit.filter((r) => !["won", "lost"].includes(r.status ?? ""));
  if (best >= 0.999 && open.length === 1) return { inquiry: open[0] };
  if (best >= 0.999 && hit.length === 1) return { inquiry: hit[0] };
  return { candidates: (open.length ? open : hit).slice(0, 10).map(inqBrief), message: "어느 인콰이어리인지 사용자에게 번호와 내용을 보여주고 물어보세요. 임의로 고르지 않습니다." };
}

// ───────────────────────── 기준 견적(베낄 구성) ─────────────────────────

type BaseLine = QuoteDraftItem & { no: number };
type Base = { label: string; inquiryId: string | null; customer: string; lines: BaseLine[]; nego: QuoteNego | null; notes: string | null; deliveryDays: number | null; quoteName: string | null; final: number };

const toLine = (r: any, no: number): BaseLine => ({
  no,
  itemCode: r.item_code || null,
  itemName: r.item_name,
  spec: r.spec || null,
  quantity: Math.max(1, intOf(r.quantity)),
  unitPrice: intOf(r.unit_price),
  costPrice: intOf(r.cost_price),
  category1: r.category1 || null,
  category2: r.category2 || null,
  isAdjustment: !!r.is_adjustment,
});

async function quoteBase(c: PoolClient, q: any): Promise<Base> {
  // 화면·PDF와 같은 순서(sort_order), 추가 항목은 뒤로
  const rows = (await c.query(
    `SELECT * FROM quotation_items WHERE quotation_id = $1 ORDER BY COALESCE(is_adjustment, false), sort_order NULLS LAST, id`,
    [q.id],
  )).rows;
  const like = {
    status: q.status, currency: q.currency, discountType: q.discount_type, discountValue: q.discount_value,
    discountTruncUnit: q.discount_trunc_unit, categoryDiscounts: q.category_discounts,
  };
  return {
    label: q.quote_number,
    inquiryId: q.inquiry_id,
    customer: q.customer_name ?? "",
    lines: rows.map((r, i) => toLine(r, i + 1)),
    nego: parseStoredNego(like),
    notes: q.notes,
    deliveryDays: q.delivery_days,
    quoteName: q.quote_name,
    final: computeQuoteTotals(like, rows.map((r) => ({ amount: r.amount, category1: r.category1, category2: r.category2, isAdjustment: r.is_adjustment }))).afterDiscount,
  };
}

const QUOTE_SQL = `SELECT q.*, i.customer_name FROM quotations q LEFT JOIN inquiries i ON i.id = q.inquiry_id`;

async function loadBase(c: PoolClient, input: any): Promise<Base | null> {
  const qn = str(input?.base_quote_number);
  const pn = str(input?.base_project_number);
  if (qn) {
    const rows = (await c.query(`${QUOTE_SQL} WHERE lower(q.quote_number) = lower($1) ORDER BY q.created_at DESC`, [qn])).rows;
    if (rows.length === 0) throw new Error(`견적 '${qn}'이(가) 없습니다. quotation_info로 견적 번호를 확인하세요.`);
    const cust = str(input?.base_customer);
    const hit = rows.length > 1 && cust ? rows.filter((r) => nameSimilarity(cust, r.customer_name ?? "") >= 0.6) : rows;
    if (hit.length !== 1) throw new Error(`견적 번호 '${qn}'이(가) ${rows.length}건입니다(${rows.map((r) => r.customer_name).join(", ")}). base_customer로 고객사를 함께 넘기세요.`);
    if (hit[0].currency === "USD") throw new Error("해외(USD) 견적은 기준으로 쓸 수 없습니다.");
    return quoteBase(c, hit[0]);
  }
  if (pn) {
    const rows = (await c.query(
      `SELECT id, customer_name, inquiry_id, total_amount FROM projects WHERE project_number = $1 AND COALESCE(currency, 'KRW') = 'KRW'`,
      [pn],
    )).rows;
    const cust = str(input?.base_customer);
    const hit = rows.length > 1 && cust ? rows.filter((r) => nameSimilarity(cust, r.customer_name ?? "") >= 0.6) : rows;
    if (hit.length !== 1) throw new Error(rows.length ? `프로젝트 '${pn}'이(가) ${rows.length}건입니다. base_customer로 고객사를 함께 넘기세요.` : `프로젝트 '${pn}'이(가) 없습니다.`);
    const items = (await c.query(`SELECT * FROM project_items WHERE project_id = $1 ORDER BY sort_order NULLS LAST, id`, [hit[0].id])).rows;
    if (items.length) {
      return {
        label: `프로젝트 ${pn}`, inquiryId: hit[0].inquiry_id, customer: hit[0].customer_name ?? "", lines: items.map((r, i) => toLine(r, i + 1)),
        nego: null, notes: null, deliveryDays: null, quoteName: null, final: num(hit[0].total_amount) || items.reduce((s, r) => s + num(r.amount), 0),
      };
    }
    const q = hit[0].inquiry_id
      ? (await c.query(`${QUOTE_SQL} WHERE q.inquiry_id = $1 AND COALESCE(q.currency, 'KRW') = 'KRW' ORDER BY q.created_at DESC LIMIT 1`, [hit[0].inquiry_id])).rows[0]
      : null;
    if (!q) throw new Error(`프로젝트 '${pn}'에 품목도 견적도 없습니다.`);
    return quoteBase(c, q);
  }
  return null;
}

const baseView = (b: Base) => ({
  quote: b.label,
  customer: b.customer,
  final_supply: b.final,
  nego: b.nego ? negoText(b.nego) : null,
  delivery_days: b.deliveryDays,
  lines: b.lines.map((l) => ({ no: l.no, code: l.itemCode, name: l.itemName, spec: l.spec, qty: l.quantity, unit_price: l.unitPrice, section: sectionOf(l) })),
});

function negoText(n: QuoteNego): string {
  const parts = Object.entries(n.categoryDiscounts).filter(([, v]) => num(v) > 0).map(([k, v]) => `${k} ${v}%`);
  if (n.totalNegoValue > 0) parts.push(n.totalNegoType === "pct" ? `전체 ${n.totalNegoValue}%` : `전체 ${won(n.totalNegoValue)}원`);
  return parts.join(", ") || "없음";
}

// ───────────────────────── 도구 1: quotation_info ─────────────────────────

export async function quotationInfo(input: any) {
  return readOnly(async (c) => {
    const out: any = {};
    if (str(input?.inquiry_number) || str(input?.customer)) {
      const f = await findInquiry(c, input);
      if ("inquiry" in f) {
        const i = f.inquiry;
        out.inquiry = {
          ...inqBrief(i),
          size: [i.product_width, i.product_depth, i.product_height].filter(Boolean).join("x") || null,
          material: i.material, supply_speed: i.supply_speed,
          ...(i.region === "overseas" ? { overseas: "해외 건은 AI 비서로 견적을 만들 수 없다. 견적 화면을 안내한다." } : {}),
        };
        const qs = (await c.query(`${QUOTE_SQL} WHERE q.inquiry_id = $1 AND COALESCE(q.currency, 'KRW') = 'KRW' ORDER BY q.created_at DESC LIMIT 5`, [i.id])).rows;
        // 가장 최근 견적은 줄까지, 나머지는 요약만
        out.quotes_of_this_inquiry = [];
        for (let k = 0; k < qs.length; k++) {
          const q = qs[k];
          const b = await quoteBase(c, q);
          out.quotes_of_this_inquiry.push({ date: q.quote_date, status: q.status, ...(k === 0 ? baseView(b) : { quote: b.label, final_supply: b.final, nego: b.nego && negoText(b.nego) }) });
        }
      } else Object.assign(out, { inquiry_candidates: f.candidates, message: f.message });
    }
    if (str(input?.base_quote_number) || str(input?.base_project_number)) out.base = baseView((await loadBase(c, input))!);

    // 비슷한 지난 견적: 고객사 또는 품목(코드·이름)으로
    const bc = str(input?.similar_customer);
    const bi = str(input?.similar_item);
    if (bc || bi) {
      let rows = (await c.query(
        `${QUOTE_SQL} WHERE COALESCE(q.currency, 'KRW') = 'KRW'
           AND ($1 = '' OR EXISTS (SELECT 1 FROM quotation_items x WHERE x.quotation_id = q.id AND (x.item_code ILIKE '%' || $1 || '%' OR x.item_name ILIKE '%' || $1 || '%')))
         ORDER BY q.created_at DESC LIMIT 300`,
        [bi.replace(/[%_\\]/g, "")],
      )).rows;
      if (bc) rows = rows.filter((r) => nameSimilarity(bc, r.customer_name ?? "") >= 0.6);
      const seen = new Set<string>(); // 같은 인콰이어리는 마지막 개정만
      rows = rows.filter((r) => !seen.has(r.inquiry_id) && seen.add(r.inquiry_id)).slice(0, 4);
      out.similar_quotes = [];
      for (const q of rows) out.similar_quotes.push({ date: q.quote_date, ...baseView(await quoteBase(c, q)) });
    }
    // 견적이 없는 건인데 기준도 말하지 않았으면, 고를 수 있게 최근 견적을 짧게 보여준다
    if (out.inquiry && !out.quotes_of_this_inquiry?.length && !out.base && !out.similar_quotes?.length) {
      const rows = (await c.query(`${QUOTE_SQL} WHERE COALESCE(q.currency, 'KRW') = 'KRW' ORDER BY q.created_at DESC LIMIT 40`)).rows;
      const seen = new Set<string>();
      out.recent_quotes = [];
      for (const q of rows) {
        if (seen.has(q.inquiry_id) || out.recent_quotes.length >= 5) continue;
        seen.add(q.inquiry_id);
        const b = await quoteBase(c, q);
        const equipment = b.lines.filter((l) => l.category1 !== "SERVICE" && !l.isAdjustment);
        if (equipment.length < 2) continue; // 부품 하나·출장만 있는 견적은 구성 예로 맞지 않음
        out.recent_quotes.push({ date: q.quote_date, quote: b.label, customer: b.customer, main: equipment.map((l) => l.itemName).join(", "), final_supply: b.final });
      }
      out.recent_quotes_note = "사용자가 구성을 말하지 않았으면 이 중 2~3개를 보여주고 어느 견적처럼 할지 묻는다.";
    }
    if (input?.catalog === true) {
      out.catalog = (await c.query(
        `SELECT item_code, item_name, spec, category1, category2, sales_price FROM item_master
         WHERE active IS NOT FALSE AND COALESCE(sales_price, 0) > 0 ORDER BY category1, category2, item_code`,
      )).rows.map((r) => [r.item_code, r.item_name, r.spec || "", `${r.category1}/${r.category2 ?? ""}`, r.sales_price]);
      out.catalog_columns = ["item_code", "name", "spec", "section", "list_price"];
    }
    out.note = "금액은 VAT 별도. final_supply는 네고·절사까지 반영한 최종 공급가액이다.";
    return out;
  });
}

// ───────────────────────── 도구 2: draft_quotation ─────────────────────────

export type QuotationDraft = {
  kind: "quotation";
  id: string;
  createdAt: string;
  inquiry: { id: string; number: string; customer: string; product: string | null; contactName: string | null; companyName: string | null; email: string | null };
  contacts: Array<{ name: string | null; email: string }>;
  base: string | null;
  state: QuoteDraftState;
  numberPreview: string;
  warnings: string[];
};

export async function draftQuotation(input: any): Promise<{ proposal: QuotationDraft; summary: any; note: string } | Exclude<Found, { inquiry: any }>> {
  return readOnly(async (c) => {
    const f = await findInquiry(c, input);
    if (!("inquiry" in f)) return f;
    const inq = f.inquiry;
    if (inq.region === "overseas") throw new Error("해외(USD) 견적은 환율 계산이 필요해 AI 비서로 만들 수 없습니다. 인콰이어리의 [견적 및 내역] 탭에서 만들도록 안내하세요.");
    const warnings: string[] = [];
    if (inq.status === "won") warnings.push("이미 수주로 표시된 인콰이어리입니다. 추가 견적이 맞는지 확인하세요.");
    if (inq.status === "lost") warnings.push("실주로 표시된 인콰이어리입니다.");

    const base = await loadBase(c, input);
    const revision = !!base && base.inquiryId === inq.id; // 같은 건의 개정이면 단가·네고까지 그대로
    const keepPrice = revision || input?.keep_base_prices === true;
    const master = new Map<string, any>((await c.query(`SELECT * FROM item_master`)).rows.map((r) => [String(r.item_code).toLowerCase(), r]));
    const settings = (await c.query(`SELECT quotation_notes_template, quotation_category_order FROM company_settings LIMIT 1`)).rows[0] ?? {};

    // 1) 기준 견적의 줄
    let lines: Array<BaseLine & { from: "base" | "add" }> = [];
    if (base) {
      const nos = new Set(base.lines.map((l) => l.no));
      const check = (n: any, label: string) => {
        if (!nos.has(Number(n))) throw new Error(`${label}의 줄 번호 ${n}이(가) 기준 견적(${base.label})에 없습니다. quotation_info의 lines.no(1~${base.lines.length})를 쓰세요.`);
        return Number(n);
      };
      const remove = new Set(list(input?.remove_lines).map((n) => check(n, "remove_lines")));
      const change = new Map(list(input?.change_lines).map((x) => [check(x?.no, "change_lines"), x]));
      const times = Math.max(1, intOf(input?.multiply_sets) || 1);
      const priceDiff: string[] = [];
      for (const l of base.lines) {
        if (remove.has(l.no)) continue;
        // 다른 고객 견적의 할인 줄은 가져오지 않는다
        if (l.isAdjustment && l.unitPrice < 0 && !keepPrice) {
          warnings.push(`기준 견적의 할인 줄 '${l.itemName}'(${won(l.unitPrice)}원)은 넣지 않았습니다.`);
          continue;
        }
        const m = l.itemCode ? master.get(l.itemCode.toLowerCase()) : null;
        const listPrice = intOf(m?.sales_price);
        let unitPrice = l.unitPrice;
        if (m && listPrice > 0 && listPrice !== l.unitPrice) {
          if (keepPrice) priceDiff.push(`${l.itemName} ${won(l.unitPrice)}원(현재 판매가 ${won(listPrice)}원)`);
          else {
            priceDiff.push(`${l.itemName} ${won(l.unitPrice)}원 → ${won(listPrice)}원`);
            unitPrice = listPrice;
          }
        }
        if (m && m.active === false) warnings.push(`'${l.itemName}'은(는) 지금 숨겨진(단종) 품목입니다.`);
        const ch: any = change.get(l.no);
        const quantity = ch?.quantity != null ? intOf(ch.quantity) : l.category1 === "SERVICE" ? l.quantity : l.quantity * times;
        if (quantity < 1) continue;
        lines.push({
          ...l, quantity, from: "base",
          unitPrice: ch?.unit_price != null ? intOf(ch.unit_price) : unitPrice,
          costPrice: intOf(m?.cost) || l.costPrice,
        });
      }
      if (times > 1 && base.lines.some((l) => l.category1 === "SERVICE")) warnings.push(`장비 수량만 ${times}배로 하고 설치·서비스 수량은 그대로 두었습니다.`);
      if (priceDiff.length) warnings.push(`${keepPrice ? "현재 판매가와 다른 단가를 그대로 썼습니다" : `기준 견적(${base.label}) 단가 대신 현재 판매가를 썼습니다`}: ${priceDiff.join(", ")}`);
    }

    // 2) 판매품목에서 추가
    for (const x of list(input?.add_items)) {
      const code = str(x?.item_code);
      const m = master.get(code.toLowerCase());
      if (!m) throw new Error(`판매품목 코드 '${code}'이(가) 없습니다. quotation_info(catalog: true)의 item_code를 쓰거나, 목록에 없는 품목이면 custom_items로 넘기세요.`);
      if (m.active === false) warnings.push(`'${m.item_name}'은(는) 지금 숨겨진(단종) 품목입니다.`);
      lines.push({
        ...toLine({ ...m, unit_price: x?.unit_price ?? m.sales_price, cost_price: m.cost, quantity: x?.quantity ?? 1 }, 0), from: "add",
      });
    }
    // 3) 목록에 없는 품목. 음수 단가는 할인 줄(추가 항목)로
    for (const x of list(input?.custom_items)) {
      const name = str(x?.name);
      if (!name) continue;
      const unitPrice = intOf(x?.unit_price);
      const sec = str(x?.section).toUpperCase();
      const adj = unitPrice < 0 || !DEFAULT_SECTIONS.includes(sec);
      lines.push({
        no: 0, from: "add", itemCode: null, itemName: name, spec: str(x?.spec) || null, quantity: Math.max(1, intOf(x?.quantity) || 1), unitPrice,
        costPrice: Math.max(0, intOf(x?.cost_price)), category1: adj ? "추가" : sec, category2: null, isAdjustment: adj,
      });
      if (!unitPrice) warnings.push(`'${name}'의 단가가 없습니다. 카드에서 입력하세요.`);
      else if (unitPrice > 0 && !x?.cost_price) warnings.push(`'${name}'은(는) 원가를 몰라 마진에 원가가 빠져 있습니다.`);
    }
    if (lines.length === 0) throw new Error("품목이 없습니다. base_quote_number(비슷한 견적) 또는 add_items를 넘기세요.");

    // 섹션끼리 모으기: 기준 견적의 섹션 순서 → 회사 설정 순서. 추가 항목은 맨 뒤
    let order: string[] = [];
    try {
      order = JSON.parse(settings.quotation_category_order || "[]") || [];
    } catch {}
    const rank = [...lines.filter((l) => l.from === "base" && !l.isAdjustment).map(sectionOf), ...order, ...DEFAULT_SECTIONS];
    const pos = (l: BaseLine) => (l.isAdjustment ? 1e6 : rank.indexOf(sectionOf(l)) < 0 ? 1e5 : rank.indexOf(sectionOf(l)));
    lines = lines.map((l, i) => ({ l, i })).sort((a, b) => pos(a.l) - pos(b.l) || a.i - b.i).map((x) => x.l);
    const items: QuoteDraftItem[] = lines.map(({ no: _no, from: _from, ...l }) => l);

    // 4) 네고
    const sections = new Set(items.filter((i) => !i.isAdjustment).map(sectionOf));
    // 부가세 포함으로 말한 금액은 공급가액으로 바꾼다 (부가세 10%)
    const finalAmount = input?.final_amount ?? (input?.final_amount_with_vat != null ? Math.round(intOf(input.final_amount_with_vat) / 1.1) : null);
    const said = finalAmount != null || input?.total_nego_percent != null || input?.total_nego_amount != null || list(input?.section_nego).length > 0 || input?.no_nego === true;
    let nego: QuoteNego = { categoryDiscounts: {}, totalNegoType: "pct", totalNegoValue: 0, truncUnit: 1000 };
    if (revision && base!.nego) nego = said ? { ...nego, truncUnit: base!.nego.truncUnit } : base!.nego;
    else if (base?.nego && negoText(base.nego) !== "없음" && !said) warnings.push(`기준 견적(${base.label})의 네고(${negoText(base.nego)})는 적용하지 않았습니다. 필요하면 카드에서 넣으세요.`);
    const baseSum = base ? base.lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0) : 0;
    if (base && !base.nego && !said && base.final < baseSum) {
      warnings.push(`${base.label}의 계약금액은 네고를 거친 ${won(base.final)}원인데(품목 합계 ${won(baseSum)}원) 그 네고는 적용하지 않았습니다.`);
    }
    if (input?.round_unit != null) {
      if (!TRUNC_UNITS.includes(Number(input.round_unit))) throw new Error(`round_unit은 ${TRUNC_UNITS.join(", ")} 중 하나입니다.`);
      nego = { ...nego, truncUnit: Number(input.round_unit) };
    }
    for (const x of list(input?.section_nego)) {
      const sec = Array.from(sections).find((s) => s.toLowerCase() === str(x?.section).toLowerCase());
      if (!sec) throw new Error(`섹션 '${x?.section}'이(가) 이 견적에 없습니다. 있는 섹션: ${Array.from(sections).join(", ")}`);
      const pct = num(x?.percent);
      if (pct < 0 || pct > 100) throw new Error("네고 %는 0~100입니다.");
      nego.categoryDiscounts = { ...nego.categoryDiscounts, [sec]: pct };
    }
    if (input?.total_nego_percent != null) nego = { ...nego, totalNegoType: "pct", totalNegoValue: Math.min(100, Math.max(0, num(input.total_nego_percent))) };
    if (input?.total_nego_amount != null) nego = { ...nego, totalNegoType: "amt", totalNegoValue: Math.max(0, intOf(input.total_nego_amount)) };
    if (finalAmount != null) {
      const target = intOf(finalAmount);
      const before = draftTotals({ items, nego: { ...nego, totalNegoValue: 0, truncUnit: 0 } }).afterDiscount;
      if (target <= 0) throw new Error("final_amount는 0보다 커야 합니다.");
      if (target > before) warnings.push(`말씀하신 최종 금액 ${won(target)}원이 품목 합계 ${won(before)}원보다 커서 네고로 맞출 수 없습니다. 단가나 품목을 확인하세요.`);
      else nego = { ...nego, totalNegoType: "amt", totalNegoValue: before - target, truncUnit: nego.truncUnit > 0 && target % nego.truncUnit === 0 ? nego.truncUnit : 0 };
    }

    // 5) 나머지 칸
    const days = intOf(input?.delivery_days);
    const deliveryDays = days > 0 ? Math.min(999, days) : base?.deliveryDays ?? null;
    if (!deliveryDays) warnings.push("납기가 비어 있습니다. 카드에서 일수를 넣으면 견적서에 인쇄됩니다.");
    else if (days <= 0) warnings.push(`납기 ${deliveryDays}일은 기준 견적에서 가져왔습니다.`);
    const state: QuoteDraftState = {
      inquiryId: inq.id,
      quoteName: str(input?.quote_name) || (revision ? base!.quoteName ?? "" : ""),
      quoteDate: todayKst(),
      deliveryDays,
      notes: (revision && base!.notes) || settings.quotation_notes_template || "",
      nego,
      items,
    };

    const t = draftTotals(state);
    const zero = items.filter((i) => !i.unitPrice && i.itemCode).map((i) => i.itemName);
    if (zero.length) warnings.push(`단가가 0원인 품목: ${zero.join(", ")}`);
    if (t.margin < 0) warnings.push(`원가(${won(t.cost)}원)보다 낮은 견적입니다.`);
    warnings.push(...draftProblems(state));

    const siblings = (await c.query(`SELECT quote_number, status FROM quotations WHERE inquiry_id = $1`, [inq.id])).rows;
    const drafts = siblings.filter((q) => !["sent", "accepted"].includes(q.status ?? "")).map((q) => q.quote_number);
    if (drafts.length) warnings.push(`아직 보내지 않은 작성중 견적(${drafts.join(", ")})이 있습니다. 저장하면 그것과 별도로 새 번호로 만들어집니다.`);
    const contacts = inq.customer_id
      ? (await c.query(`SELECT contact_name, email FROM companies WHERE customer_id = $1 AND email LIKE '%@%' ORDER BY contact_name`, [inq.customer_id])).rows
          .map((r) => ({ name: r.contact_name || null, email: String(r.email).trim() }))
      : [];

    return {
      proposal: {
        kind: "quotation",
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        inquiry: {
          id: inq.id, number: inq.inquiry_number, customer: inq.customer_name, product: inq.product_info || null,
          contactName: inq.snapshot_contact_name || null, companyName: inq.snapshot_company_name || null, email: inq.snapshot_email?.trim() || null,
        },
        contacts,
        base: base?.label ?? null,
        state,
        numberPreview: nextQuoteNumber({ year: inq.year, inquiryNumber: inq.inquiry_number }, siblings.map((q) => String(q.quote_number))),
        warnings,
      },
      summary: { price_basis: keepPrice ? `기준(${base!.label})의 단가 그대로` : "현재 판매가(사용자가 말한 단가는 그대로)", supply: t.supplyAmount, nego: negoText(nego), discount: t.actualDiscount, final_supply: t.afterDiscount, vat: t.tax, total: t.total, cost: t.cost, margin: t.margin },
      note:
        "견적 초안 카드를 화면에 띄웠다. 아직 저장되지 않았다. 사용자가 카드에서 고치고 [견적서 저장]을 누르며, 메일은 저장 후 [메일 보내기]로 직접 보낸다. " +
        "답변은 짧게: 인콰이어리·고객사, 기준 견적, 최종 공급가액(summary 그대로), 네고, warnings. 단가를 어디서 가져왔는지는 summary.price_basis대로만 말한다. 품목 표는 카드에 있으니 다시 쓰지 않는다. 저장·발송됐다고 말하지 않는다.",
    };
  });
}

// AI 비서 초안 도구: 영업 인콰이어리(신규 등록 / 기존 건에 메모·변경).
// 여기서는 아무것도 저장하지 않는다. 고객사·담당자·기존 인콰이어리를 ERP 데이터로 확인해 '제안 카드' 데이터를 만들 뿐이고,
// 저장은 사용자가 카드의 버튼으로 기존 API(POST /api/inquiries, POST /api/inquiries/:id/memos, PATCH /api/inquiries/:id)를 직접 부른다.
import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { readOnly } from "./assistant-reports";
import { findCompanies, nameSimilarity, companyKey } from "./company-match";

const todayKst = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, "");

export const PROBABILITY_LABELS = ["미설정", "1. 문의", "2. 미팅", "3. 사양협의", "4. 비딩", "5. 발주전"];
export const STATUS_LABELS: Record<string, string> = { active: "진행중", quoted: "견적", won: "수주", lost: "실주", none: "미설정" };
const MATERIALS = ["steel", "플라스틱", "고무류"];
const INDUSTRIES = ["자동차", "전기", "전자부품", "화장품", "기타"];

function probability(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : null;
}
function status(v: unknown): string | null {
  return typeof v === "string" && v in STATUS_LABELS ? v : null;
}

/** 신규 인콰이어리 번호 미리보기 — storage.getNextInquiryNumber와 같은 규칙(저장할 때 서버가 다시 매긴다) */
async function nextInquiryNumber(c: PoolClient, year: number, region: "domestic" | "overseas") {
  const rows = (await c.query(`SELECT inquiry_number FROM inquiries WHERE year = $1`, [year])).rows;
  const pattern = region === "overseas" ? /^\d+-E(\d+)$/ : /^\d+-(\d+)$/;
  let max = 0;
  for (const r of rows) {
    const m = String(r.inquiry_number ?? "").match(pattern);
    if (m) max = Math.max(max, parseInt(m[1]));
  }
  return `${String(year).slice(-2)}-${region === "overseas" ? "E" : ""}${max + 1}`;
}

type Brief = {
  id: string;
  inquiryNumber: string;
  customerName: string;
  productInfo: string | null;
  status: string | null;
  probability: number | null;
  expectedDate: string | null;
  deliveryDate: string | null;
  memo: string | null;
  createdAt: string | null;
  memoCount: number;
  lastMemoAt: string | null;
};

const BRIEF_SQL = `
  SELECT i.id, i.inquiry_number, i.customer_name, i.product_info, i.status, i.probability,
         i.expected_date, i.delivery_date, i.memo, to_char(i.created_at, 'YYYY-MM-DD') AS created_at,
         i.customer_id, i.year,
         (SELECT COUNT(*)::int FROM inquiry_memos m WHERE m.inquiry_id = i.id) AS memo_count,
         (SELECT left(MAX(m.created_at), 10) FROM inquiry_memos m WHERE m.inquiry_id = i.id) AS last_memo_at
  FROM inquiries i`;

const toBrief = (r: any): Brief => ({
  id: r.id,
  inquiryNumber: r.inquiry_number,
  customerName: r.customer_name,
  productInfo: r.product_info ?? null,
  status: r.status ?? null,
  probability: r.probability ?? null,
  expectedDate: r.expected_date ?? null,
  deliveryDate: r.delivery_date ?? null,
  memo: r.memo ?? null,
  createdAt: r.created_at ?? null,
  memoCount: r.memo_count ?? 0,
  lastMemoAt: r.last_memo_at ?? null,
});

// ─────────────────────────── 신규 인콰이어리 ───────────────────────────

type Contact = { id: string; name: string; phone: string | null; email: string | null };

async function customerInfo(c: PoolClient, id: string) {
  const cust = (await c.query(`SELECT id, company_name, region FROM customers WHERE id = $1`, [id])).rows[0];
  if (!cust) return null;
  const contacts: Contact[] = (await c.query(
    `SELECT id, contact_name, phone, email FROM companies WHERE customer_id = $1 AND contact_name IS NOT NULL AND contact_name <> '' ORDER BY contact_name`,
    [id],
  )).rows.map((r: any) => ({ id: r.id, name: r.contact_name, phone: r.phone?.trim() || null, email: r.email?.trim() || null }));
  // 같은 고객사의 진행 중 인콰이어리(중복 등록 방지)
  const existing = (await c.query(
    `${BRIEF_SQL}
     WHERE (i.customer_id = $1 OR regexp_replace(lower(i.customer_name), '[^0-9a-z가-힣]', '', 'g') = $2)
       AND COALESCE(i.status, 'none') NOT IN ('won', 'lost')
     ORDER BY i.created_at DESC NULLS LAST LIMIT 6`,
    [id, companyKey(cust.company_name)],
  )).rows.map(toBrief);
  return { cust, region: (cust.region === "overseas" ? "overseas" : "domestic") as "domestic" | "overseas", contacts, existing };
}

export type InquiryDraft = {
  kind: "inquiry";
  id: string;
  createdAt: string;
  customer: {
    id: string | null;
    name: string;
    match: "exact" | "candidates" | "none";
    candidates: Array<{ id: string; name: string; usage: Record<string, number> }>;
    region: "domestic" | "overseas";
  };
  contacts: Contact[];
  // 후보 고객사별 담당자·진행 중 건(카드에서 후보를 고르면 바로 바꿔 보여준다)
  customerInfo: Record<string, { region: "domestic" | "overseas"; contacts: Contact[]; existing: Brief[] }>;
  contact: { companyId: string | null; name: string | null; phone: string | null; email: string | null };
  inquiry: {
    customerName: string;
    productInfo: string | null;
    year: number;
    probability: number;
    status: string;
    expectedDate: string | null;
    deliveryDate: string | null;
    memo: string | null;
    productWidth: string | null;
    productDepth: string | null;
    productHeight: string | null;
    weight: string | null;
    material: string | null;
    productType: string | null;
    industry: string | null;
    supplySpeed: string | null;
    region: "domestic" | "overseas";
  };
  note: string | null; // 저장 후 메모(이력)로 남길 원문
  existing: Brief[]; // 같은 고객사의 진행 중 인콰이어리 — 새로 만들지 말고 메모로 붙일 건인지 확인용
  nextNumberPreview: string | null;
  warnings: string[];
};

export async function draftInquiry(input: any): Promise<{ proposal: InquiryDraft; note: string }> {
  const customerQuery = String(input?.customer ?? "").trim();
  if (!customerQuery) throw new Error("customer(고객사)가 필요합니다.");

  return readOnly(async (c) => {
    const warnings: string[] = [];
    const today = todayKst();

    // ── 고객사: 같은 이름(법인격·공백 무시)이 하나면 연결, 아니면 후보를 보여주고 사용자가 고른다 ──
    const found = (await findCompanies(c, customerQuery, "고객사", 12)).filter((x) => x.kind === "고객사" && x.id);
    const exact = found.filter((x) => x.score === 1);
    const chosen = exact.length === 1 ? exact[0] : null;
    const candidates = chosen ? [] : found.slice(0, 6).map((x) => ({ id: x.id as string, name: x.name, usage: x.usage }));
    const match: InquiryDraft["customer"]["match"] = chosen ? "exact" : candidates.length ? "candidates" : "none";
    if (match === "candidates")
      warnings.push(`고객사 '${customerQuery}'가 고객사 목록과 정확히 일치하지 않습니다. 비슷한 이름: ${candidates.map((x) => x.name).join(", ")} — 카드에서 고르거나 '새 고객사'를 선택하세요.`);
    else if (match === "none") warnings.push(`'${customerQuery}'는 고객사 목록에 없습니다. 저장하면 새 고객사로 등록됩니다.`);

    const info: InquiryDraft["customerInfo"] = {};
    for (const x of chosen ? [chosen] : candidates) {
      const ci = await customerInfo(c, x.id as string);
      if (ci) info[x.id as string] = { region: ci.region, contacts: ci.contacts, existing: ci.existing };
    }
    const cust = chosen ? { id: chosen.id as string, company_name: chosen.name } : null;
    const cinfo = cust ? info[cust.id] : undefined;
    const region: "domestic" | "overseas" = cinfo?.region === "overseas" || input?.region === "overseas" ? "overseas" : "domestic";
    const contacts = cinfo?.contacts ?? [];
    const existing = cinfo?.existing ?? [];

    // ── 담당자: 등록 연락처와 이름이 같으면 연결, 아니면 저장 때 새 담당자로 추가 ──
    const contactName = str(input?.contact_name);
    const sameContact = contactName ? contacts.find((x) => norm(x.name) === norm(contactName)) : undefined;
    const contact = sameContact
      ? { companyId: sameContact.id, name: sameContact.name, phone: sameContact.phone, email: sameContact.email }
      : { companyId: null, name: contactName, phone: str(input?.contact_phone), email: str(input?.contact_email) };
    if (contactName && !sameContact && cust)
      warnings.push(`담당자 '${contactName}'은(는) 등록된 연락처가 아닙니다 — 저장하면 새 담당자로 추가됩니다.`);

    if (existing.length)
      warnings.push(`이 고객사에 진행 중인 인콰이어리가 ${existing.length}건 있습니다. 같은 건이면 새로 만들지 말고 기존 건에 메모로 남기세요.`);

    const expected = isDate(input?.expected_date) ? input.expected_date : null;
    const delivery = isDate(input?.delivery_date) ? input.delivery_date : null;
    if (expected && expected < today) warnings.push(`예상일자 ${expected}이 오늘보다 이전입니다.`);
    const year = Number(today.slice(0, 4));
    const material = str(input?.material);
    const industry = str(input?.industry);

    const proposal: InquiryDraft = {
      kind: "inquiry",
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      customer: { id: cust?.id ?? null, name: cust?.company_name ?? customerQuery, match, candidates, region },
      contacts,
      customerInfo: info,
      contact,
      inquiry: {
        customerName: cust?.company_name ?? customerQuery,
        productInfo: str(input?.product_info),
        year,
        probability: probability(input?.probability) ?? 1,
        status: status(input?.status) ?? "active",
        expectedDate: expected,
        deliveryDate: delivery,
        memo: str(input?.memo),
        productWidth: str(input?.product_width),
        productDepth: str(input?.product_depth),
        productHeight: str(input?.product_height),
        weight: str(input?.weight),
        material: material && MATERIALS.includes(material) ? material : null,
        productType: str(input?.product_type),
        industry: industry && INDUSTRIES.includes(industry) ? industry : null,
        supplySpeed: str(input?.supply_speed),
        region,
      },
      note: str(input?.note),
      existing,
      nextNumberPreview: await nextInquiryNumber(c, year, region).catch(() => null),
      warnings,
    };
    if (material && !proposal.inquiry.material) warnings.push(`재질 '${material}'은 선택지(${MATERIALS.join("/")})에 없어 비워 두었습니다.`);
    if (industry && !proposal.inquiry.industry) warnings.push(`분야 '${industry}'는 선택지(${INDUSTRIES.join("/")})에 없어 비워 두었습니다.`);

    return {
      proposal,
      note:
        "인콰이어리 초안 카드를 화면에 띄웠다. 아직 저장되지 않았다. 사용자가 카드에서 고친 뒤 [인콰이어리 저장]을 누르면 저장된다(OneDrive 폴더도 그때 만들어진다). " +
        "답변은 짧게: 고객사·제품·단계·예상일자, 메모로 남길 내용, warnings. existing이 있으면 기존 건 번호를 짚고 '기존 건에 메모로 남길까요?'라고 묻는다. 저장됐다고 말하지 않는다.",
    };
  });
}

// ─────────────────────── 기존 인콰이어리에 메모·변경 ───────────────────────

export type InquiryUpdateDraft = {
  kind: "inquiry_update";
  id: string;
  createdAt: string;
  query: string;
  candidates: Brief[]; // 첫 번째가 가장 그럴듯한 건. 하나뿐이면 그대로 선택된다
  selectedId: string | null;
  note: string | null; // 새 메모(이력)
  changes: {
    probability?: number;
    status?: string;
    expectedDate?: string;
    deliveryDate?: string;
    productInfo?: string;
    memo?: string;
  };
  warnings: string[];
};

export async function draftInquiryUpdate(input: any): Promise<{ proposal: InquiryUpdateDraft; note: string }> {
  const number = str(input?.inquiry_number);
  const customer = str(input?.customer);
  const keyword = str(input?.keyword);
  if (!number && !customer && !keyword) throw new Error("inquiry_number, customer, keyword 중 하나는 필요합니다.");

  return readOnly(async (c) => {
    const warnings: string[] = [];
    const today = todayKst();
    let candidates: Brief[] = [];

    if (number) {
      // "41" 처럼 연도 없이 말하면 올해 번호로 본다
      const full = /^\d+$/.test(number) ? `${today.slice(2, 4)}-${number}` : number;
      candidates = (await c.query(`${BRIEF_SQL} WHERE lower(i.inquiry_number) = lower($1)`, [full])).rows.map(toBrief);
      if (!candidates.length) warnings.push(`인콰이어리 번호 '${full}'를 찾지 못했습니다.`);
    }
    if (!candidates.length && (customer || keyword)) {
      const rows = (await c.query(`${BRIEF_SQL} ORDER BY i.created_at DESC NULLS LAST`)).rows;
      const kw = keyword ? norm(keyword) : "";
      const scored = rows
        .map((r: any) => {
          const cs = customer ? nameSimilarity(customer, r.customer_name ?? "") : 1;
          const hay = norm(`${r.product_info ?? ""} ${r.memo ?? ""} ${r.inquiry_number ?? ""}`);
          const kw_ok = !kw || hay.includes(kw);
          const open = !["won", "lost"].includes(r.status ?? "");
          return { r, score: cs + (open ? 0.1 : 0), ok: cs >= 0.6 && kw_ok };
        })
        .filter((x) => x.ok)
        .sort((a, b) => b.score - a.score);
      candidates = scored.slice(0, 8).map((x) => toBrief(x.r));
      if (!candidates.length)
        warnings.push(`${[customer && `고객사 '${customer}'`, keyword && `'${keyword}'`].filter(Boolean).join(" · ")}에 맞는 인콰이어리를 찾지 못했습니다.`);
    }

    // 하나로 좁혀지면 선택. 여러 건이면 사용자가 고른다
    const open = candidates.filter((x) => !["won", "lost"].includes(x.status ?? ""));
    const selectedId = candidates.length === 1 ? candidates[0].id : open.length === 1 && !number ? open[0].id : null;
    if (candidates.length > 1) warnings.push(`해당하는 인콰이어리가 ${candidates.length}건입니다 — 카드에서 맞는 건을 고르세요.`);
    const picked = candidates.find((x) => x.id === selectedId);
    if (picked && ["won", "lost"].includes(picked.status ?? ""))
      warnings.push(`${picked.inquiryNumber}은(는) 이미 '${STATUS_LABELS[picked.status!]}' 상태입니다. 진행 중으로 되살리려면 상태도 바꾸세요.`);

    const changes: InquiryUpdateDraft["changes"] = {};
    const p = probability(input?.probability);
    if (p != null) changes.probability = p;
    const s = status(input?.status);
    if (s) changes.status = s;
    if (isDate(input?.expected_date)) changes.expectedDate = input.expected_date;
    if (isDate(input?.delivery_date)) changes.deliveryDate = input.delivery_date;
    if (str(input?.product_info)) changes.productInfo = str(input.product_info)!;
    if (str(input?.memo)) changes.memo = str(input.memo)!;
    if (s === "won") warnings.push("상태를 '수주'로만 바꾸면 프로젝트는 생기지 않습니다. 수주는 인콰이어리 화면의 [프로젝트 전환]으로 하세요.");

    const note = str(input?.note);
    if (!note && !Object.keys(changes).length) warnings.push("남길 메모나 바꿀 값이 없습니다.");

    return {
      proposal: {
        kind: "inquiry_update",
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        query: [number, customer, keyword].filter(Boolean).join(" · "),
        candidates,
        selectedId,
        note,
        changes,
        warnings,
      },
      note:
        "인콰이어리 메모·변경 카드를 화면에 띄웠다. 아직 저장되지 않았다. 사용자가 카드에서 건을 고르고 [저장]을 누르면 메모가 추가되고 바뀐 값이 반영된다. " +
        "답변은 짧게: 대상 건(번호·고객사·제품), 남길 메모, 바뀔 값(전→후), warnings. 후보가 여러 건이면 카드에서 고르라고 한다. 저장됐다고 말하지 않는다.",
    };
  });
}

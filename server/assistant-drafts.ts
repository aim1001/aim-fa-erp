// AI 비서 초안 도구: 발주서.
// 여기서는 아무것도 저장하지 않는다. 매입처·품목·단가를 ERP 데이터로 확인해 '제안 카드' 데이터를 만들 뿐이고,
// 저장(POST /api/purchase-orders)과 메일 발송은 사용자가 카드의 버튼으로 기존 API를 직접 부른다.
import { randomUUID } from "crypto";
import { readOnly } from "./assistant-reports";
import { normalizeCompanyName } from "@shared/company-name";
import { findCompanies } from "./company-match";

const num = (v: unknown) => Number(v ?? 0) || 0;
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, "");
const todayKst = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isKrw = (c: unknown) => !c || /^(won|krw|원)$/i.test(String(c));

export type PoDraftItem = {
  itemCode: string | null;
  itemName: string;
  spec: string | null;
  brand: string | null;
  category1: string | null;
  quantity: number;
  unitPrice: number;
  amount: number;
  priceSource: string; // 단가를 어디서 가져왔는지
  lastPoPrice: number | null;
  lastPoDate: string | null;
  masterCost: number | null;
  warnings: string[];
};

export type PoDraft = {
  kind: "purchase_order";
  id: string;
  createdAt: string;
  vendor: {
    id: string | null;
    name: string;
    match: "exact" | "normalized" | "candidates" | "none";
    candidates: Array<{ id: string; name: string }>;
    email: string | null;
    contacts: Array<{ id: string; name: string; email: string | null }>;
  };
  order: {
    vendor: string;
    vendorId: string | null;
    vendorContactId: string | null;
    description: string;
    status: "일반" | "수입";
    orderDate: string;
    expectedDeliveryDate: string | null;
    year: number;
    staffId: string | null;
    contactPerson: string | null;
    paymentTerms: string;
    deliveryLocation: string | null;
    warrantyTerms: string | null;
    memo: string | null;
  };
  items: PoDraftItem[];
  totals: { supplyAmount: number; taxAmount: number; totalAmount: number };
  nextOrderNumberPreview: string | null;
  warnings: string[];
};

export async function draftPurchaseOrder(input: any): Promise<{ proposal: PoDraft; note: string }> {
  const vendorQuery = String(input?.vendor ?? "").trim();
  const rawItems: any[] = Array.isArray(input?.items) ? input.items : [];
  if (!vendorQuery) throw new Error("vendor(매입처)가 필요합니다.");
  if (rawItems.length === 0) throw new Error("items(발주 품목)가 한 개 이상 필요합니다.");

  return readOnly(async (c) => {
    const warnings: string[] = [];
    const today = todayKst();

    // ── 매입처 ──
    const vendors = (await c.query(`SELECT id, company_name, contact_email, default_payment_terms FROM vendors`)).rows;
    const vq = normalizeCompanyName(vendorQuery);
    let vMatch: PoDraft["vendor"]["match"] = "none";
    let v: any = vendors.find((x: any) => x.company_name === vendorQuery);
    if (v) vMatch = "exact";
    else {
      const same = vendors.filter((x: any) => normalizeCompanyName(x.company_name) === vq);
      if (same.length === 1) [v, vMatch] = [same[0], "normalized"];
    }
    // 정확히 같지 않으면 비슷한 이름(예: 선우하이텍 → 선우하이테크)을 후보로 — 고르는 건 사용자
    const candidates = v
      ? []
      : (await findCompanies(c, vendorQuery, "매입처", 12))
          .filter((x) => x.kind === "매입처" && x.id)
          .slice(0, 6)
          .map((x) => ({ id: x.id as string, name: x.name }));
    if (!v && candidates.length) {
      vMatch = "candidates";
      warnings.push(`매입처 '${vendorQuery}'가 거래처 목록과 정확히 일치하지 않습니다. 비슷한 이름: ${candidates.map((x) => x.name).join(", ")} — 카드에서 골라 주세요.`);
    } else if (!v) {
      warnings.push(`매입처 '${vendorQuery}'가 거래처 목록에 없습니다. 이 이름 그대로 발주되며, 이메일 주소는 직접 입력해야 합니다.`);
    }
    const contacts = v
      ? (await c.query(`SELECT id, name, email FROM vendor_contacts WHERE vendor_id = $1 ORDER BY name`, [v.id])).rows
      : [];

    if (v && !v.contact_email && !contacts.some((x: any) => x.email))
      warnings.push(`'${v.company_name}'에 등록된 이메일이 없습니다 — 메일을 보낼 때 받는 분 주소를 직접 입력해야 합니다.`);

    // ── 회사 기본값(신규 발주 화면과 같은 규칙) ──
    const s = (await c.query(`SELECT * FROM company_settings LIMIT 1`)).rows[0] ?? {};
    const staff = s.po_default_staff_id
      ? (await c.query(`SELECT name FROM staff WHERE id = $1`, [s.po_default_staff_id])).rows[0]
      : null;

    // ── 품목: 구매품목 마스터 + 최근 발주 단가 ──
    const master = (await c.query(
      `SELECT item_code, item_name, spec, brand, category1, cost, currency, active FROM purchase_items`,
    )).rows;
    const items: PoDraftItem[] = [];
    for (const ri of rawItems) {
      const name = String(ri?.name ?? ri?.item_name ?? "").trim();
      if (!name) continue;
      const spec = ri?.spec ? String(ri.spec).trim() : "";
      const qty = Math.max(1, Math.round(num(ri?.quantity) || 1));
      const code = ri?.item_code ? String(ri.item_code).trim() : "";
      const iw: string[] = [];

      let m: any = code ? master.find((x: any) => x.item_code === code) : null;
      if (!m) {
        const byName = master.filter((x: any) => norm(x.item_name) === norm(name));
        m =
          byName.find((x: any) => spec && norm(x.spec) === norm(spec)) ??
          (byName.length === 1 && (!spec || !x_spec(byName[0])) ? byName[0] : null);
        if (!m && byName.length > 1)
          iw.push(`같은 이름 품목이 ${byName.length}개(규격: ${byName.map((x: any) => x.spec || "없음").join(", ")}) — 규격을 확인하세요.`);
      }
      if (!m) {
        const partial = master.filter((x: any) => norm(x.item_name).includes(norm(name)) || norm(name).includes(norm(x.item_name)));
        if (partial.length === 1) {
          m = partial[0];
          iw.push(`'${name}'를 마스터 품목 '${m.item_name}${m.spec ? ` ${m.spec}` : ""}'로 보았습니다. 맞는지 확인하세요.`);
        }
      }
      if (!m) iw.push("구매품목 마스터에 없는 품목 — 자유 품목으로 발주됩니다.");
      if (m && m.active === false) iw.push("숨김 처리된 품목입니다.");

      const itemName = m?.item_name ?? name;
      const itemSpec = (m?.spec ?? spec) || null;
      const last = (await c.query(
        `SELECT poi.unit_price, po.order_date, po.vendor
         FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id
         WHERE COALESCE(poi.is_adjustment, false) = false AND poi.unit_price > 0
           AND (($1 <> '' AND poi.item_code = $1)
             OR (regexp_replace(lower(poi.item_name), '\\s', '', 'g') = $2
                 AND ($3 = '' OR COALESCE(poi.spec, '') = '' OR regexp_replace(lower(poi.spec), '\\s', '', 'g') = $3)))
         ORDER BY po.order_date DESC NULLS LAST LIMIT 1`,
        [m?.item_code ?? code, norm(itemName), norm(itemSpec)],
      )).rows[0];
      const lastPoPrice = last ? num(last.unit_price) : null;
      const masterCost = m && isKrw(m.currency) && num(m.cost) > 0 ? num(m.cost) : null;
      if (m && !isKrw(m.currency)) iw.push(`마스터 단가가 외화(${m.currency} ${num(m.cost).toLocaleString()})입니다. 원화 단가를 확인하세요.`);

      let unitPrice = Math.round(num(ri?.unit_price));
      let priceSource = "요청에 적힌 단가";
      if (!unitPrice) {
        if (lastPoPrice) [unitPrice, priceSource] = [lastPoPrice, `최근 발주 단가(${last.order_date ?? "날짜 없음"}${last.vendor ? `, ${last.vendor}` : ""})`];
        else if (masterCost) [unitPrice, priceSource] = [masterCost, "구매품목 기준 단가"];
        else [unitPrice, priceSource] = [0, "단가 없음"];
      }
      if (!unitPrice) iw.push("단가를 찾지 못했습니다 — 카드에서 입력하세요.");
      const ref = lastPoPrice ?? masterCost;
      if (unitPrice && ref && Math.abs(unitPrice - ref) / ref >= 0.3)
        iw.push(`단가 ${unitPrice.toLocaleString()}원이 기준(${ref.toLocaleString()}원)과 ${Math.round(((unitPrice - ref) / ref) * 100)}% 차이 납니다.`);

      items.push({
        itemCode: m?.item_code ?? (code || null),
        itemName,
        spec: itemSpec,
        brand: m?.brand ?? null,
        category1: m?.category1 ?? null,
        quantity: qty,
        unitPrice,
        amount: unitPrice * qty,
        priceSource,
        lastPoPrice,
        lastPoDate: last?.order_date ?? null,
        masterCost,
        warnings: iw,
      });
    }
    if (items.length === 0) throw new Error("품목 이름이 비어 있습니다.");

    const supplyAmount = items.reduce((t, i) => t + i.amount, 0);
    const taxAmount = Math.round(supplyAmount * 0.1); // 신규 발주 화면과 같은 계산
    const expected = isDate(input?.expected_delivery_date) ? input.expected_delivery_date : null;
    if (!expected) warnings.push("납품(입고) 예정일이 없습니다 — 저장하려면 카드에서 입력해야 합니다.");
    else if (expected < today) warnings.push(`납품 예정일 ${expected}이 오늘보다 이전입니다.`);

    // 발주 연도 = 오늘 기준(발주 목록의 선택 연도와 같은 방식). 번호는 저장할 때 서버가 매기며, 여기선 미리보기만.
    const year = Number(today.slice(0, 4));
    const nextNo = await c
      .query(`SELECT order_number FROM purchase_orders WHERE year = $1`, [year])
      .then((r) => {
        let max = 0;
        for (const x of r.rows) {
          const mm = String(x.order_number ?? "").match(/^[Pp]?\d+-(\d+)$/); // storage.getNextOrderNumber와 같은 규칙
          if (mm) max = Math.max(max, parseInt(mm[1]));
        }
        return `p${String(year).slice(-2)}-${max + 1}`;
      })
      .catch(() => null);

    const description =
      String(input?.description ?? "").trim() ||
      [input?.project_number ? String(input.project_number).trim() : "", items.map((i) => i.itemName).join(", ")].filter(Boolean).join(" ");

    const proposal: PoDraft = {
      kind: "purchase_order",
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      vendor: {
        id: v?.id ?? null,
        name: v?.company_name ?? vendorQuery,
        match: vMatch,
        candidates,
        email: v?.contact_email ?? null,
        contacts: contacts.map((x: any) => ({ id: x.id, name: x.name, email: x.email })),
      },
      order: {
        vendor: v?.company_name ?? vendorQuery,
        vendorId: v?.id ?? null,
        vendorContactId: null,
        description,
        status: input?.status === "수입" ? "수입" : "일반",
        orderDate: today,
        expectedDeliveryDate: expected,
        year,
        staffId: s.po_default_staff_id ?? null,
        contactPerson: staff?.name ?? null,
        paymentTerms: String(input?.payment_terms ?? "").trim() || v?.default_payment_terms || s.po_default_payment_terms || "입고후 익월말",
        deliveryLocation: s.address ?? null,
        warrantyTerms: s.po_default_warranty_terms || "하자보증 1년",
        memo: input?.memo ? String(input.memo) : null,
      },
      items,
      totals: { supplyAmount, taxAmount, totalAmount: supplyAmount + taxAmount },
      nextOrderNumberPreview: nextNo,
      warnings,
    };
    return {
      proposal,
      note:
        "초안 카드를 화면에 띄웠다. 아직 저장되지 않았다. 사용자가 카드에서 내용을 고친 뒤 [발주서 저장]을 누르면 저장되고, 메일은 저장 후 [메일 보내기]로 사용자가 직접 보낸다. " +
        "답변에서는 핵심 내용(매입처·품목·합계)과 warnings를 짧게 알려 주고, 저장·발송됐다고 말하지 않는다.",
    };
  });
}

function x_spec(m: any) {
  return String(m?.spec ?? "").trim();
}

// ERP AI 비서 (1단계: 조회·분석 전용)
// - Claude API 도구 호출(tool use) 루프를 이 서버에서 직접 돌린다.
// - 도구는 전부 읽기 전용. 수정은 다음 단계에서 "제안 → 확인 → 실행"으로 추가.
// - 대화 기록은 클라이언트가 들고 있다가 매 요청마다 통째로 보낸다(서버는 무상태).
import Anthropic from "@anthropic-ai/sdk";
import type { Express, Request, Response } from "express";
import { pool } from "./db";
import { receivablesReport, unissuedInvoicesReport } from "./assistant-reports";

type MessageParam = Anthropic.Beta.BetaMessageParam;
type Tool = Anthropic.Beta.BetaTool;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

// 기본은 빠른 모드(Haiku). 돈·정책 판단처럼 정확도가 중요하면 Haiku가 [정밀검토 추천]을 붙이고,
// 사용자가 버튼을 누르면 같은 질문을 정밀 모드(Sonnet)로 다시 돌린다.
type Mode = "fast" | "precise";
const MODELS: Record<Mode, string> = {
  fast: "claude-haiku-5-5",
  precise: "claude-sonnet-5-5",
};
const MAX_STEPS = 12; // 한 질문에서 도구 호출 왕복 최대 횟수
const MAX_RESULT_CHARS = 40_000; // 도구 결과 1건당 최대 글자수(토큰 비용 방지)

// USD / 100만 토큰. 응답 model 기준으로 계산(서버 측 fallback으로 다른 모델이 답할 수 있음).
type Price = { input: number; output: number; cacheWrite: number; cacheRead: number };
const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
};
// Haiku 5.5는 프롬프트가 10만 토큰을 넘으면 단가가 5배
const HAIKU_LONG: Price = { input: 0.5, output: 2.5, cacheWrite: 0.625, cacheRead: 0.05 };

let client: Anthropic | null = null;
function getClient(): Anthropic | null {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!client) client = new Anthropic();
  return client;
}

// ───────────────────────── 시스템 프롬프트 ─────────────────────────

// 시스템 프롬프트는 모드·날짜와 무관하게 **항상 같은 글자**여야 한다.
// (이전 턴의 thinking 블록은 같은 system으로 만들어진 대화에서만 유효 — 바뀌면 400. 캐시도 깨짐)
// 오늘 날짜는 새 사용자 질문 앞에 "[오늘: YYYY-MM-DD]"로 붙인다(withToday).
// [정밀검토 추천] 줄은 두 모델 모두 붙일 수 있고, 화면은 빠른 모드 답변일 때만 버튼으로 보여준다.
const SYSTEM_PROMPT = `너는 AIM FA(공장자동화 장비 회사) 사내 ERP의 업무 비서다. 사용자 질문 앞의 [오늘: YYYY-MM-DD]가 오늘 날짜(KST)다.
사용자는 사내 직원이고 한국어로 묻는다. 한국어로 간결하게 답한다.

## 지금 할 수 있는 일 (1단계)
- 도구로 ERP 데이터를 **조회·분석만** 한다. 데이터를 바꾸는 도구는 아직 없다.
- 수정·숨김·삭제·발주서 생성 요청을 받으면: 조회로 근거를 확인한 뒤, 바꿀 대상과 바꿀 값을 표로 정리한 "변경안"을 제시하고,
  "수정 기능은 아직 연결되지 않았습니다. 이 변경안대로 ERP 화면에서 직접 반영하거나, 다음 단계에서 자동 반영 기능을 붙일 수 있습니다"라고 안내한다.
- 추측으로 숫자를 만들지 않는다. 모르면 조회하고, 조회로도 알 수 없으면 모른다고 말한다.
- 판단 기준(예: "필요없는 부품"의 기준, "이상한 단가"의 기준)은 답변에 짧게 밝힌다. 기준이 애매하면 기준안을 제시하고 사용자에게 확인받는다.

## 답변 형식
- 목록은 마크다운 표(| 열 | 열 |)로, 행이 많으면 상위 20개만 보여주고 전체 건수를 적는다.
- 금액은 원화 정수에 천 단위 쉼표(예: 1,234,000원). 통화가 USD인 품목은 USD로 표기.
- 강조는 **굵게**만 쓴다. 제목(#)은 쓰지 않는다.

## 데이터 구조 요약
- purchase_items: 구매품목(부품) 마스터. cost=기준 매입단가, currency(won/WON=원화, USD), active=false면 숨김, default_vendor/vendor_id=기본 매입처.
- item_master: 판매품목(장비) 마스터. cost=원가, sales_price=판매가, active=false면 숨김. item_components=판매품목 구성부품(BOM).
- purchase_orders / purchase_order_items: 발주서와 품목 줄. **발주 품목 줄은 대부분 item_code가 비어 있다** → 품목명(item_name)으로 매칭해야 한다.
- vendors: 매입처. customers: 고객사. inquiries: 영업 인콰이어리. projects: 수주 프로젝트(인콰이어리 전환으로만 생성).
- sales_invoices / purchase_invoices: 매출/매입 세금계산서. payments: 수금·지급 레코드(type=income/expense, status=planned/completed).
- bank_transactions: 은행 거래내역(matched_sales_invoice_id 등으로 계산서와 매칭).
- 테이블·컬럼이 확실하지 않으면 describe_tables로 먼저 확인하고 query_db로 조회한다.

## 업무 규칙 (틀리기 쉬운 것)
- 매출계산서 수금액(수금관리·거래원장 공용 규칙) = max(은행거래 매칭 합계 bank_transactions.credit_amount, 완료 수금 payments(type='income', status='completed') 합계 COALESCE(actual_amount, amount)). sales_invoices.status='paid'면 총액 전액 수금으로 본다. 미수 = total_amount − 수금액.
- **미수금은 발행된 계산서(issue_date 있음)만** 대상이다. issue_date가 NULL이면 아직 발행 전(미발행)이다.
- **미발행 계산서** = issue_date NULL이고 planned_issue_date(발행 예정일)가 있는 것. 프로젝트 전환 때 자동 생성된 예정분(placeholder, invoice_number NULL)이다. 예정일이 오늘보다 이전이면 "발행 지연".
- 같은 프로젝트·단계(invoice_stage)에 발행분과 미발행 예정분이 함께 있거나, 같은 금액·같은 날짜 계산서가 2건이면 중복일 수 있다. project_id가 없는 계산서도 따로 짚는다.
- 미수 금액이 공급가의 10%(부가세)와 같으면 부가세만 미입금됐을 가능성을 짚는다.
- **미수·수금 질문은 receivables_report, 계산서 미발행 질문은 unissued_invoices_report를 먼저 쓴다.** 도구가 준 합계·건수를 그대로 옮기고 숫자를 직접 더하거나 빼지 않는다. 도구에 없는 합계가 필요하면 query_db의 SUM으로 구한다.
- 도구의 flags는 확인이 필요한 후보다. 확정처럼 말하지 말고 "~로 보입니다, 확인 필요"로 쓴다. 거래처명은 도구가 준 표기 그대로 쓴다.
- 국세(부가세)와 세무서(체납 분납)는 다른 항목이다. 합치지 않는다.
- 대표 개인명의 큰 출금은 대부분 매입성이다. 급여로 보지 않는다.
- 거래처명은 (주)/㈜/주식회사/공백 차이로 같은 회사가 여러 표기로 있을 수 있다.

## 정밀 검토 추천
아래 중 하나라도 해당하면 답변의 **맨 마지막 줄**에 정확히 이 형식으로 한 줄을 붙인다:
[정밀검토 추천] 왜 더 꼼꼼한 검토가 필요한지 한 문장
- 돈·수금·미수·세금 금액을 확정하거나 계산서와 입금을 맞춰 보는 답
- 여러 건을 바꾸는 변경안(숨김·단가 수정 등) 또는 처리 방침·정책 판단
- 조회 결과끼리 맞지 않거나, 데이터 해석이 애매하거나, 네 답에 확신이 낮을 때
단순 조회·목록·건수 질문에는 붙이지 않는다. 이 줄 외에는 검토 모드 이야기를 하지 않는다.`;

// 새 사용자 질문(문자열)에만 오늘 날짜를 붙인다. 이미 붙어 있으면(정밀 재실행 등) 그대로.
function withToday(messages: MessageParam[]): MessageParam[] {
  const last = messages[messages.length - 1];
  if (last?.role !== "user" || typeof last.content !== "string" || last.content.startsWith("[오늘:")) return messages;
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
  return [...messages.slice(0, -1), { role: "user", content: `[오늘: ${today}]\n${last.content}` }];
}

// ───────────────────────── 도구 정의 ─────────────────────────

const TOOLS: Tool[] = [
  {
    name: "describe_tables",
    description:
      "DB 테이블 목록 또는 지정한 테이블의 컬럼(이름·타입)을 보여준다. query_db로 SQL을 쓰기 전에 컬럼명이 확실하지 않으면 먼저 호출한다.",
    input_schema: {
      type: "object",
      properties: {
        tables: {
          type: "array",
          items: { type: "string" },
          description: "컬럼을 볼 테이블 이름들. 비우면 전체 테이블 이름과 컬럼 수만 반환.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "query_db",
    description:
      "읽기 전용 SQL(SELECT 또는 WITH ... SELECT) 한 문장을 실행해 최대 200행을 반환한다. PostgreSQL 문법. 쓰기·DDL은 거부된다. 전용 도구로 안 되는 조회에 쓴다.",
    input_schema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "SELECT 또는 WITH로 시작하는 SQL 한 문장. 세미콜론으로 여러 문장 금지." },
        purpose: { type: "string", description: "이 조회로 무엇을 확인하려는지 한 줄 설명(로그용)." },
      },
      required: ["sql", "purpose"],
      additionalProperties: false,
    },
  },
  {
    name: "search_purchase_items",
    description:
      "구매품목(부품) 마스터를 품목명·코드·규격·브랜드·매입처로 검색한다. 각 품목의 발주 이력 건수와 최근 발주 단가도 함께 준다.",
    input_schema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "검색어. 비우면 전체(최대 200건)." },
        include_inactive: { type: "boolean", description: "숨김(active=false) 품목도 포함할지. 기본 false." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "purchase_price_history",
    description:
      "특정 부품의 발주 단가 이력(발주일·발주번호·매입처·수량·단가)을 최근순으로 보여준다. 품목코드 또는 품목명 일부로 찾는다.",
    input_schema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "품목코드 또는 품목명 일부" },
      },
      required: ["keyword"],
      additionalProperties: false,
    },
  },
  {
    name: "find_price_anomalies",
    description:
      "구매품목의 기준단가(cost)가 의심스러운 품목을 찾는다: 단가 없음/0원, 실제 발주 단가 중앙값과 3배 이상 차이, 발주 단가끼리 5배 이상 편차. 원화 품목만 발주 단가와 비교한다.",
    input_schema: {
      type: "object",
      properties: {
        include_inactive: { type: "boolean", description: "숨김 품목도 포함할지. 기본 false." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "find_unused_purchase_items",
    description:
      "최근 N개월 동안 발주가 없는 활성 구매품목을 찾는다(숨김 후보). 마지막 발주일과 전체 발주 횟수를 함께 준다. 발주된 적이 한 번도 없는 품목도 포함. 발주는 있으나 발주일이 비어 있는 품목은 사용 중으로 보고 제외한다.",
    input_schema: {
      type: "object",
      properties: {
        months: { type: "integer", description: "기준 개월 수. 기본 12." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "receivables_report",
    description:
      "미수금 집계(수금관리 화면과 같은 규칙, 서버가 계산). 요약 합계(화면 기준 순미수·미수 건 합계·과입금·음수 수정계산서·발행 전 입금·경과일 구간), " +
      "미수가 남은 계산서 목록(오래된 순, 부가세만 미입금·부분입금·수정계산서 상계 후보·같은 날 같은 금액·은행/수금기록 불일치 표시), 거래처별 합계, " +
      "과입금(은행 입금 여러 건이 한 계산서에 매칭된 경우 등) 목록을 준다. 미수·수금·과입금 질문에는 이 도구를 먼저 쓴다.",
    input_schema: {
      type: "object",
      properties: {
        customer: { type: "string", description: "거래처명 일부(법인격 표기·공백 무시). 생략하면 전체." },
        project_number: { type: "string", description: "프로젝트 번호(예: 26-11). 생략하면 전체." },
        year: { type: "integer", description: "작성일(없으면 발행일) 연도. 생략하면 전체 기간." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "unissued_invoices_report",
    description:
      "미발행 매출계산서(발행 예정분) 집계(서버가 계산). 요약 합계(전체·예정일 지남·30일 내·정리 필요), 예정일 순 목록과 정리 필요 표시" +
      "(프로젝트 미연결·번호 충돌·같은 단계 발행분/예정분 중복과 금액 배수·입금됐는데 미발행), 프로젝트별 계약 공급가 대비 계산서(발행+예정) 합계 검증을 준다. " +
      "계산서 미발행·발행 예정·정리 질문에는 이 도구를 먼저 쓴다.",
    input_schema: {
      type: "object",
      properties: {
        customer: { type: "string", description: "거래처명 일부. 생략하면 전체." },
        project_number: { type: "string", description: "프로젝트 번호. 생략하면 전체." },
      },
      additionalProperties: false,
    },
  },
];

// ───────────────────────── 도구 실행 ─────────────────────────

const BLOCKED_WORDS = /\b(onedrive_tokens|user_sessions|copy)\b/i;
const BLOCKED_FUNCS = /\b(pg_read|pg_ls|pg_stat_file|lo_import|lo_export|lo_get|dblink|pg_sleep|pg_terminate|pg_cancel|set_config|pg_reload)/i;

async function readOnlyQuery(sqlText: string, params: unknown[] = [], limit = 200) {
  const conn = await pool.connect();
  try {
    await conn.query("BEGIN READ ONLY");
    await conn.query("SET LOCAL statement_timeout = '8s'");
    const r = await conn.query(`SELECT * FROM (${sqlText}) AS q LIMIT ${limit + 1}`, params);
    const truncated = r.rows.length > limit;
    return { rows: truncated ? r.rows.slice(0, limit) : r.rows, truncated };
  } finally {
    await conn.query("ROLLBACK").catch(() => {});
    conn.release();
  }
}

// 품목명 정규화(소문자·공백 제거) — 발주 줄은 item_code가 대부분 비어 있어 이름으로 매칭
const NORM = (col: string) => `regexp_replace(lower(coalesce(${col}, '')), '\\s', '', 'g')`;

// 발주 품목 줄 + 발주 헤더(조정 줄·0원 줄 제외)
const PO_LINES = `
  SELECT poi.item_code, poi.item_name, poi.spec, poi.quantity, poi.unit_price,
         po.order_date, po.order_number, po.vendor,
         ${NORM("poi.item_name")} AS norm_name, ${NORM("poi.spec")} AS norm_spec
  FROM purchase_order_items poi
  JOIN purchase_orders po ON po.id = poi.purchase_order_id
  WHERE COALESCE(poi.is_adjustment, false) = false AND poi.unit_price > 0`;

// 구매품목 ↔ 발주 줄 매칭: 코드 일치, 또는 품목명 일치 + 규격 일치(한쪽 규격이 비어 있으면 이름만으로)
// 예: "방진고무"라도 규격이 RUB-A1과 C-VD2020-18이면 다른 부품
const MATCH = `((l.item_code IS NOT NULL AND l.item_code <> '' AND l.item_code = pi.item_code)
  OR (l.norm_name = ${NORM("pi.item_name")}
      AND (l.norm_spec = '' OR ${NORM("pi.spec")} = '' OR l.norm_spec = ${NORM("pi.spec")})))`;

export async function runTool(name: string, input: any): Promise<unknown> {
  switch (name) {
    case "describe_tables": {
      const tables: string[] = Array.isArray(input?.tables) ? input.tables : [];
      if (tables.length === 0) {
        return readOnlyQuery(
          `SELECT table_name, COUNT(*)::int AS columns FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name NOT IN ('onedrive_tokens', 'user_sessions')
           GROUP BY table_name ORDER BY table_name`,
        );
      }
      return readOnlyQuery(
        `SELECT table_name, column_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = ANY($1::text[])
           AND table_name NOT IN ('onedrive_tokens', 'user_sessions')
         ORDER BY table_name, ordinal_position`,
        [tables],
        500,
      );
    }

    case "query_db": {
      const raw = String(input?.sql ?? "").trim().replace(/;\s*$/, "");
      if (!/^(select|with)\b/i.test(raw)) throw new Error("SELECT 또는 WITH로 시작하는 조회만 가능합니다.");
      if (raw.includes(";")) throw new Error("SQL은 한 문장만 실행할 수 있습니다.");
      if (BLOCKED_WORDS.test(raw) || BLOCKED_FUNCS.test(raw)) throw new Error("허용되지 않는 테이블 또는 함수가 포함되어 있습니다.");
      console.log(`[assistant] query_db: ${String(input?.purpose ?? "").slice(0, 120)}`);
      return readOnlyQuery(raw);
    }

    case "search_purchase_items": {
      const kw = String(input?.keyword ?? "").trim();
      const includeInactive = input?.include_inactive === true;
      return readOnlyQuery(
        `WITH l AS (${PO_LINES})
         SELECT pi.item_code, pi.item_name, pi.spec, pi.brand, pi.default_vendor, pi.cost, pi.currency, pi.unit, pi.active,
                (SELECT COUNT(*)::int FROM l WHERE ${MATCH}) AS po_count,
                (SELECT l.unit_price FROM l WHERE ${MATCH} ORDER BY l.order_date DESC NULLS LAST LIMIT 1) AS last_po_price,
                (SELECT MAX(l.order_date) FROM l WHERE ${MATCH}) AS last_po_date
         FROM purchase_items pi
         WHERE ($1 = '' OR pi.item_name ILIKE '%' || $1 || '%' OR pi.item_code ILIKE '%' || $1 || '%'
                OR pi.spec ILIKE '%' || $1 || '%' OR pi.brand ILIKE '%' || $1 || '%' OR pi.default_vendor ILIKE '%' || $1 || '%')
           AND ($2 OR COALESCE(pi.active, true))
         ORDER BY pi.item_name`,
        [kw, includeInactive],
      );
    }

    case "purchase_price_history": {
      const kw = String(input?.keyword ?? "").trim();
      if (!kw) throw new Error("keyword가 필요합니다.");
      return readOnlyQuery(
        `SELECT order_date, order_number, vendor, item_code, item_name, spec, quantity, unit_price
         FROM (${PO_LINES}) l
         WHERE l.item_code ILIKE '%' || $1 || '%' OR l.item_name ILIKE '%' || $1 || '%'
         ORDER BY order_date DESC NULLS LAST`,
        [kw],
      );
    }

    case "find_price_anomalies": {
      const includeInactive = input?.include_inactive === true;
      return readOnlyQuery(
        `WITH l AS (${PO_LINES}),
         s AS (
           SELECT pi.id,
                  COUNT(l.unit_price)::int AS po_count,
                  percentile_cont(0.5) WITHIN GROUP (ORDER BY l.unit_price) AS po_median,
                  MIN(l.unit_price) AS po_min, MAX(l.unit_price) AS po_max, MAX(l.order_date) AS last_po_date
           FROM purchase_items pi LEFT JOIN l ON ${MATCH}
           GROUP BY pi.id
         )
         SELECT * FROM (
           SELECT pi.item_code, pi.item_name, pi.spec, pi.cost, pi.currency, pi.unit, pi.active,
                  s.po_count, round(s.po_median)::int AS po_median, s.po_min, s.po_max, s.last_po_date,
                  CASE
                    WHEN pi.cost IS NULL OR pi.cost = 0 THEN '기준단가 없음/0원'
                    WHEN lower(coalesce(pi.currency, 'won')) = 'won' AND s.po_median IS NOT NULL
                         AND (pi.cost > s.po_median * 3 OR pi.cost * 3 < s.po_median) THEN '기준단가와 발주단가 차이 3배 이상'
                    WHEN s.po_count >= 2 AND s.po_max > s.po_min * 5 THEN '발주단가끼리 편차 5배 이상'
                  END AS reason
           FROM purchase_items pi JOIN s ON s.id = pi.id
           WHERE $1 OR COALESCE(pi.active, true)
         ) x
         WHERE reason IS NOT NULL
         ORDER BY reason, item_name`,
        [includeInactive],
      );
    }

    case "find_unused_purchase_items": {
      const months = Number.isInteger(input?.months) && input.months > 0 ? input.months : 12;
      return readOnlyQuery(
        `WITH l AS (${PO_LINES}),
         s AS (
           SELECT pi.id, COUNT(l.unit_price)::int AS po_count, MAX(l.order_date) AS last_po_date
           FROM purchase_items pi LEFT JOIN l ON ${MATCH}
           WHERE COALESCE(pi.active, true)
           GROUP BY pi.id
         )
         SELECT pi.item_code, pi.item_name, pi.spec, pi.default_vendor, pi.cost, pi.currency, s.po_count, s.last_po_date
         FROM purchase_items pi JOIN s ON s.id = pi.id
         -- 발주는 있는데 발주일이 비어 있으면 '사용 중'으로 본다(언제인지 몰라 숨김 후보에서 제외)
         WHERE s.po_count = 0
            OR s.last_po_date < to_char((now() AT TIME ZONE 'Asia/Seoul') - make_interval(months => $1), 'YYYY-MM-DD')
         ORDER BY s.last_po_date NULLS FIRST, pi.item_name`,
        [months],
      );
    }

    case "receivables_report":
      return receivablesReport(input);

    case "unissued_invoices_report":
      return unissuedInvoicesReport(input);

    default:
      throw new Error(`알 수 없는 도구: ${name}`);
  }
}

function toResultText(result: unknown): string {
  let text = JSON.stringify(result);
  if (text.length > MAX_RESULT_CHARS) {
    text = text.slice(0, MAX_RESULT_CHARS) + ' ...(결과가 너무 길어 잘림. 조건을 좁혀 다시 조회할 것)';
  }
  return text;
}

// ───────────────────────── 사용량 기록 ─────────────────────────

function costOf(model: string, usage: Anthropic.Beta.BetaUsage): number {
  const promptTokens =
    (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  const p =
    model === "claude-haiku-5-5" && promptTokens > 100_000 ? HAIKU_LONG : PRICES[model] ?? PRICES[MODELS.precise];
  const M = 1_000_000;
  return (
    ((usage.input_tokens ?? 0) * p.input +
      (usage.output_tokens ?? 0) * p.output +
      (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite +
      (usage.cache_read_input_tokens ?? 0) * p.cacheRead) /
    M
  );
}

async function logUsage(model: string, usage: Anthropic.Beta.BetaUsage): Promise<number> {
  const cost = costOf(model, usage);
  await pool
    .query(
      `INSERT INTO ai_usage_logs (feature, model, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, cost_usd)
       VALUES ('assistant', $1, $2, $3, $4, $5, $6)`,
      [
        model,
        usage.input_tokens ?? 0,
        usage.output_tokens ?? 0,
        usage.cache_creation_input_tokens ?? 0,
        usage.cache_read_input_tokens ?? 0,
        cost,
      ],
    )
    .catch((e) => console.error("[assistant] usage log failed:", e.message));
  return cost;
}

// ───────────────────────── 대화 루프 ─────────────────────────

function lastText(content: Anthropic.Beta.BetaContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

async function chat(req: Request, res: Response) {
  const anthropic = getClient();
  if (!anthropic) {
    return res.status(503).json({ message: "ANTHROPIC_API_KEY가 설정되지 않았습니다." });
  }
  const incoming = req.body?.messages;
  if (!Array.isArray(incoming) || incoming.length === 0 || incoming[incoming.length - 1]?.role !== "user") {
    return res.status(400).json({ message: "messages가 올바르지 않습니다." });
  }

  const mode: Mode = req.body?.mode === "precise" ? "precise" : "fast";
  const model = MODELS[mode];
  const messages: MessageParam[] = withToday([...incoming]);
  let reply = "";
  let totalCost = 0;
  let answeredBy = model;
  const toolsUsed: string[] = [];

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const response = await anthropic.beta.messages.create({
        model,
        max_tokens: 16000,
        // thinking-binding: 배포로 도구·프롬프트가 바뀐 뒤 이어지는 대화처럼 이전 thinking 블록이
        //   검증에 실패하면 400 대신 그 블록만 버리고 진행(drop_block).
        // server-side-fallback: 거절 시 서버 측 대체 모델 — Sonnet만 지원(Haiku 5.5는 없음)
        betas:
          mode === "precise"
            ? ["thinking-binding-controls-2026-08-01", "server-side-fallback-2026-07-01"]
            : ["thinking-binding-controls-2026-08-01"],
        ...(mode === "precise" ? { fallbacks: "default" as const } : {}),
        thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
        output_config: { effort: "medium" },
        cache_control: { type: "ephemeral" },
        system: SYSTEM_PROMPT,
        tools: TOOLS,
        messages,
      });
      answeredBy = response.model;
      totalCost += await logUsage(response.model, response.usage);

      if (response.stop_reason === "refusal") {
        reply = "이 요청은 처리할 수 없습니다. 다르게 표현해서 다시 물어봐 주세요.";
        break;
      }
      if (response.stop_reason === "max_tokens") {
        reply = "답변이 너무 길어져 중단됐습니다. 범위를 좁혀서 다시 물어봐 주세요.";
        break;
      }

      messages.push({ role: "assistant", content: response.content });

      if (response.stop_reason !== "tool_use") {
        reply = lastText(response.content);
        break;
      }

      const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      const results: ToolResult[] = await Promise.all(
        calls.map(async (call): Promise<ToolResult> => {
          toolsUsed.push(call.name);
          try {
            const out = await runTool(call.name, call.input);
            return { type: "tool_result", tool_use_id: call.id, content: toResultText(out) };
          } catch (e: any) {
            return { type: "tool_result", tool_use_id: call.id, content: `오류: ${e?.message ?? e}`, is_error: true };
          }
        }),
      );
      messages.push({ role: "user", content: results });

      if (step === MAX_STEPS - 1) {
        reply = "조회 단계가 많아 여기서 멈췄습니다. 이어서 하려면 '계속'이라고 보내 주세요.";
      }
    }

    res.json({ messages, reply, toolsUsed, costUsd: totalCost, mode, model: answeredBy });
  } catch (e: any) {
    console.error("[assistant] chat failed:", e);
    if (e instanceof Anthropic.AuthenticationError) {
      return res.status(502).json({ message: "API 키가 올바르지 않습니다." });
    }
    if (e instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ message: "요청이 많아 잠시 제한됐습니다. 잠시 후 다시 시도해 주세요." });
    }
    if (e instanceof Anthropic.APIError) {
      const msg = String(e.message || "");
      if (msg.includes("credit balance")) {
        return res.status(402).json({ message: "API 크레딧이 부족합니다. 콘솔 Billing에서 충전해 주세요." });
      }
      return res.status(502).json({ message: `AI 서버 오류 (${e.status ?? "?"})` });
    }
    return res.status(500).json({ message: "AI 비서 처리 중 오류가 발생했습니다." });
  }
}

async function usage(_req: Request, res: Response) {
  const r = await pool.query(
    `SELECT
       to_char(date_trunc('month', created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Seoul'), 'YYYY-MM') AS month,
       COUNT(*)::int AS calls,
       COALESCE(SUM(cost_usd), 0)::float AS cost_usd,
       COALESCE(SUM(input_tokens + cache_creation_tokens + cache_read_tokens), 0)::bigint AS input_tokens,
       COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens
     FROM ai_usage_logs
     WHERE created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') - interval '1 month') AT TIME ZONE 'Asia/Seoul' AT TIME ZONE 'UTC'
     GROUP BY 1 ORDER BY 1 DESC`,
  );
  const thisMonth = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 7);
  const current = r.rows.find((x) => x.month === thisMonth) ?? { month: thisMonth, calls: 0, cost_usd: 0 };
  const previous = r.rows.find((x) => x.month !== thisMonth) ?? null;
  res.json({ configured: !!process.env.ANTHROPIC_API_KEY, models: MODELS, current, previous });
}

export function registerAssistantRoutes(app: Express) {
  app.post("/api/assistant/chat", chat);
  app.get("/api/assistant/usage", usage);
}

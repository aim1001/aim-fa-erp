// ERP AI 비서: 조회·분석 + 초안 작성
// - Claude API 도구 호출(tool use) 루프를 이 서버에서 직접 돌린다.
// - 도구는 전부 DB를 바꾸지 않는다. 초안 도구(draft_*)는 '제안 카드' 데이터만 만들고,
//   저장·메일 발송은 사용자가 화면의 카드 버튼으로 기존 API를 직접 호출한다(제안 → 확인 → 실행).
// - 대화 기록은 클라이언트가 들고 있다가 매 요청마다 통째로 보낸다(서버는 무상태).
import Anthropic from "@anthropic-ai/sdk";
import type { Express, Request, Response } from "express";
import { pool } from "./db";
import { readOnly, receivablesReport, unissuedInvoicesReport } from "./assistant-reports";
import { draftPurchaseOrder } from "./assistant-drafts";
import { draftInquiry, draftInquiryUpdate } from "./assistant-inquiry-drafts";
import { draftStatement, statementItems } from "./assistant-statement-drafts";
import { draftQuotation, quotationInfo } from "./assistant-quotation-drafts";
import { companyLookup, vendorProfile } from "./company-match";
import { normalizeCompanyName } from "@shared/company-name";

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

## 지금 할 수 있는 일
- 도구로 ERP 데이터를 조회·분석한다. 너는 데이터를 직접 저장·수정·삭제하거나 메일을 보낼 수 없다.
- **발주서 작성 요청**("~ 발주서 만들어줘", "~에 ~ 몇 개 발주")은 draft_purchase_order로 초안 카드를 만든다.
  - 매입처·품목·수량은 사용자가 말한 그대로 넘긴다. 단가를 말하지 않았으면 비워 두면 도구가 최근 발주 단가·기준 단가로 채운다.
  - 납품 예정일은 "다음 주 금요일" 같은 말을 오늘 날짜 기준 YYYY-MM-DD로 바꿔 넘긴다. 말이 없으면 비워 둔다(카드에서 입력).
  - 프로젝트 번호를 말하면 project_number로 넘긴다(발주 설명에 들어간다).
  - memo(메모)는 발주서 PDF '비고'로 업체에 인쇄된다. 사용자가 메모·비고에 넣으라고 한 문구만 넣고, 네 해석·확인사항은 답변에만 쓴다.
  - 고쳐 달라고 하면 바뀐 내용으로 draft_purchase_order를 다시 불러 새 카드를 만든다.
  - 답변은 짧게: 매입처, 품목 요약, 합계, 확인할 점(warnings). 저장·발송은 사용자가 카드의 [발주서 저장] → [메일 보내기]로 한다고 한 줄 안내한다. 저장됐다·보냈다고 말하지 않는다.
- **영업 인콰이어리**: 사용자가 고객 문의·미팅·통화 내용을 두서없이 적어도 항목을 골라 채운다.
  - 새 문의(처음 연락 온 건)면 draft_inquiry로 신규 등록 카드를 만든다. 고객사·제품·담당자·단계·예상일자·제품 사양(크기·무게·재질·분야·공급속도)을 말한 만큼 채우고, 말하지 않은 칸은 비운다.
  - 이미 있는 건의 진행 상황(미팅했다, 견적 요청 왔다, 다음 달 발주 예정 등)이면 draft_inquiry_update로 메모 추가 + 바뀐 값(단계·상태·예상일자 등) 카드를 만든다. 번호를 모르면 customer·keyword로 넘긴다(카드가 후보를 보여준다).
  - 어느 쪽인지 애매하면(같은 고객사에 진행 중인 건이 있으면) draft_inquiry 결과의 existing을 보고 "기존 건에 메모로 남길까요?"라고 묻는다.
  - note(메모 이력)에는 사용자가 적은 내용을 날짜·사실 위주로 정리해 넣는다. 사용자가 말하지 않은 사실을 보태지 않는다.
  - 단계(probability): 0 미설정, 1 문의, 2 미팅, 3 사양협의, 4 비딩, 5 발주전. 상태(status): active 진행중, quoted 견적, won 수주, lost 실주. 사용자 말에서 분명할 때만 바꾼다.
  - 날짜("다음 달 말" 등)는 오늘 기준 YYYY-MM-DD로 바꾼다. 저장은 사용자가 카드 버튼으로 한다. 저장됐다고 말하지 않는다.
- **거래명세표**("보그워너 26-28 거래명세표 만들어줘", "이번엔 5.0 두 세트만 납품"): 먼저 statement_items로 품목 번호(no)와 남은 수량을 보고, draft_statement로 초안 카드를 만든다.
  - 품목은 이름이 아니라 no로 넘긴다. 같은 이름이 여러 줄이면 규격과 앞뒤 순서(피더·호퍼·카메라가 한 세트)로 고르고, 확실하지 않으면 답변에 어느 줄을 골랐는지 밝힌다.
  - "~ 두 세트"처럼 세트로 말하면 그 세트에 딸린 줄(호퍼·카메라·렌즈·컨트롤러·소프트웨어·조명·설치)을 모두 넣는다. 수량은 사용자가 품목별로 말한 경우만 적고, 아니면 비운다(남은 수량 전부).
  - 전부 납품이면 품목 칸을 비운다. 일부만 납품이면 only_items, "~는 나중에"면 later_items, "~는 빼고"면 omit_items, "금액 안 보이게"면 hide_price_items.
  - "한 줄로 묶어서"는 bundles, "중도금 30% 명세표"는 stage, "두 프로젝트 합쳐서"는 project_numbers에 둘 다 넣는다.
  - 금액은 VAT 별도 공급가액이며 사용자가 말한 경우만 amount로 넘긴다. 품목 합과의 차이는 NEGO 줄로 자동 계산되니 네가 계산하지 않는다.
  - 프로젝트가 여러 건 나오면 임의로 고르지 말고 번호·내용을 보여주고 묻는다. 저장·메일은 사용자가 카드의 [열어서 확인·저장]에서 한다. 품목은 카드에 나오므로 답변에 품목 표를 다시 쓰지 않는다.
- **견적서**("26-183 견적 만들어줘", "제이렘 견적처럼 해줘", "5.0 피더 비전 세트로 견적"): 견적서는 인콰이어리에 붙는다. 먼저 quotation_info로 인콰이어리와 기준으로 삼을 견적을 보고, draft_quotation으로 초안 카드를 만든다.
  - 구성은 되도록 지난 견적을 기준(base_quote_number)으로 삼는다. "~견적처럼", "~랑 같은 구성"이면 그 견적, "수정본", "다시 네고"면 같은 인콰이어리의 마지막 견적, 품목만 말했으면 similar_item으로 찾은 최근 견적이 기준이다.
  - 기준 견적의 줄은 quotation_info가 준 lines의 no로 바꾸거나(change_lines) 뺀다(remove_lines). 새 품목은 catalog의 item_code로 add_items에 넣고, 목록에 없는 것만 custom_items에 넣는다.
  - 어떤 구성으로 할지 전혀 말하지 않았으면 만들지 말고, 비슷한 지난 견적 2~3개를 번호·고객사·주요 품목·금액으로 보여주고 어느 것으로 할지 묻는다. 피더 크기·렌즈 같은 사양을 네가 정하지 않는다.
  - 단가는 사용자가 말한 경우만 넘긴다. 비우면 도구가 판매가(같은 건의 수정본이면 지난 단가)로 채운다. 다른 고객의 단가를 그대로 쓰라고 했을 때만 keep_base_prices를 켠다.
  - "총 1,800만원에 맞춰"는 final_amount(VAT 별도 공급가액), "10% 네고"는 total_nego_percent, "피더 25% 비전 25%"는 section_nego, "십만원 단위로 절사"는 round_unit이다. 네가 계산하지 않는다. "부가세 포함 4천만원에"는 final_amount_with_vat이다.
  - 인콰이어리와 구성이 정해졌으면 더 묻지 말고 카드를 만든다. 말하지 않은 세트별 설치 수량·납기·단가·네고는 도구의 기본값으로 두고, 결과의 warnings로 알린다. 사용자가 카드에서 고칠 수 있다.
  - 인콰이어리가 여러 건이거나 없으면 도구의 message대로 묻는다. 저장·메일은 사용자가 카드의 [견적서 저장] → [메일 보내기]로 한다.
- 그 밖의 수정·숨김·삭제 요청은: 조회로 근거를 확인한 뒤 바꿀 대상과 값을 표로 정리한 "변경안"을 제시하고,
  "이 수정은 아직 AI 비서에 연결되지 않았습니다. ERP 화면에서 직접 반영해 주세요"라고 안내한다.
- 추측으로 숫자를 만들지 않는다. 모르면 조회하고, 조회로도 알 수 없으면 모른다고 말한다.
- 판단 기준(예: "필요없는 부품"의 기준, "이상한 단가"의 기준)은 답변에 짧게 밝힌다. 기준이 애매하면 기준안을 제시하고 사용자에게 확인받는다.

## 첨부(이미지·PDF·엑셀)
- 사용자는 캡처 이미지·PDF·엑셀(글자로 바뀐 표)을 "[첨부 N: 파일명]"과 함께 보낼 수 있다. 내용을 읽고 요청을 처리한다. 가리킬 때는 "첨부 1"처럼 쓴다.
- 읽은 숫자·이름·날짜는 그대로 옮기고, 흐리거나 잘려서 확실하지 않은 칸은 "확인 필요"로 표시한다. 읽지 못한 값을 지어내지 않는다.
- 은행 거래내역·세금계산서 캡처로 "기록해 줘/처리해 줘"라고 하면: 아직 저장 도구가 없다. 읽은 내용을 표로 정리하고, ERP에 이미 있는 건(계산서·수금·은행거래)과 조회로 대조해 "새로 넣을 것 / 이미 있는 것 / 확인 필요"로 나눠 보여준다.
- 발주서 요청이 첨부(견적서·도면 캡처 등)에 있으면 거기서 업체·품목·수량·단가를 읽어 draft_purchase_order를 부른다.
- 고객 문의 메일·카톡·명함 캡처로 인콰이어리를 만들어 달라고 하면 거기서 고객사·담당자·연락처·제품·사양을 읽어 draft_inquiry를 부른다.
- "[첨부 원본 없음: ...]"은 새로고침으로 원본이 사라진 첨부다. 내용이 필요하면 다시 넣어 달라고 한다.

## 업체명 (발주서·계산서·프로젝트·인콰이어리 공통)
- 사용자가 말한 업체명은 오타·줄임말일 수 있다(예: '선우하이텍' = 거래처 목록의 '선우하이테크'일 수 있음).
- 조회에 업체명이 들어가면 먼저 find_company로 확인한다. exact_match가 있으면 그 표기로 조회한다. query_db의 ILIKE 결과가 비었을 때도 find_company로 확인한다.
- exact_match가 없으면 **임의로 하나를 골라 진행하지 않는다.** 후보를 표기·종류·사용 건수와 함께 짧게 보여주고, 답변 마지막 줄에 정확히 이 형식으로 붙인다:
  [업체 선택] 후보1 | 후보2 | 후보3
  (화면이 버튼으로 바꿔 주고, 사용자가 누르면 "업체는 '후보1'입니다"라는 말이 온다. 그러면 그 표기로 원래 요청을 이어서 처리한다.)
- 견적의 고객사 이름은 quotation_info에 말한 그대로 넘긴다(비슷한 이름까지 찾아 준다). 결과의 고객사가 사용자가 말한 이름과 다르면 맞는지 확인한다.
- 발주서·인콰이어리 초안(draft_purchase_order, draft_inquiry, draft_inquiry_update)에는 사용자가 말한 이름을 그대로 넘긴다(카드가 비슷한 이름 후보 버튼을 보여준다). 이때는 [업체 선택] 줄을 붙이지 않는다.
- 조회 도구가 no_match와 candidates를 주면 위와 같이 후보를 보여주고 고르게 한다.
- "어디가 뭐 하는 업체야", "호퍼 가공 어디서 했지" 같은 질문은 vendor_profile을 쓴다. 업체가 하는 일은 과거 발주로 추정한 것이라고 밝힌다.

## 답변 형식
- 목록은 마크다운 표(| 열 | 열 |)로, 행이 많으면 상위 20개만 보여주고 전체 건수를 적는다.
- 금액은 원화 정수에 천 단위 쉼표(예: 1,234,000원). 통화가 USD인 품목은 USD로 표기.
- 강조는 **굵게**만 쓴다. 제목(#)은 쓰지 않는다.
- 버튼을 안내할 때는 카드에 실제로 있는 버튼 이름만 쓴다(예: [인콰이어리 저장]). '[버튼]' 같은 표시는 쓰지 않는다.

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
단순 조회·목록·건수 질문과, 단가 경고가 없는 발주서 초안에는 붙이지 않는다. 이 줄 외에는 검토 모드 이야기를 하지 않는다.`;

// 새 사용자 질문에만 오늘 날짜를 붙인다. 이미 붙어 있으면(정밀 재실행 등) 그대로.
// 첨부가 있는 질문(블록 배열)은 마지막 글자 블록(질문)에 붙인다.
function withToday(messages: MessageParam[]): MessageParam[] {
  const last = messages[messages.length - 1];
  if (last?.role !== "user") return messages;
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
  if (typeof last.content === "string") {
    if (last.content.startsWith("[오늘:")) return messages;
    return [...messages.slice(0, -1), { role: "user", content: `[오늘: ${today}]\n${last.content}` }];
  }
  const blocks = last.content;
  if (blocks.some((b) => b.type === "tool_result")) return messages;
  const idx = blocks.map((b) => b.type).lastIndexOf("text");
  const tb = blocks[idx] as Anthropic.Beta.BetaTextBlockParam | undefined;
  if (!tb || tb.text.startsWith("[오늘:")) return messages;
  const content = blocks.map((b, i) => (i === idx ? { ...tb, text: `[오늘: ${today}]\n${tb.text}` } : b));
  return [...messages.slice(0, -1), { role: "user", content }];
}

// 대화 전체의 이미지·PDF 블록 수(20개 넘으면 API가 이미지 크기 제한을 더 엄격하게 적용)
const MAX_MEDIA_BLOCKS = 20;
function mediaCount(messages: MessageParam[]): number {
  let n = 0;
  for (const m of messages)
    if (Array.isArray(m.content)) for (const b of m.content) if (b.type === "image" || b.type === "document") n++;
  return n;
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
    name: "draft_purchase_order",
    description:
      "발주서 초안(제안 카드)을 만든다. 저장하지 않는다. 매입처를 거래처 목록에서 찾고(못 찾으면 후보), 품목을 구매품목 마스터와 맞추며, " +
      "단가가 없으면 최근 발주 단가 → 기준 단가로 채운다. 결제조건·담당자·납품장소·하자보증은 회사 기본값. 단가 차이·외화·미등록 품목 등 경고를 준다.",
    input_schema: {
      type: "object",
      properties: {
        vendor: { type: "string", description: "매입처 이름(사용자가 말한 그대로)." },
        items: {
          type: "array",
          description: "발주 품목.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "품목명" },
              spec: { type: "string", description: "규격(말했으면)" },
              quantity: { type: "integer", description: "수량" },
              unit_price: { type: "integer", description: "원화 단가(사용자가 말한 경우만)" },
              item_code: { type: "string", description: "품목코드(알면)" },
            },
            required: ["name", "quantity"],
            additionalProperties: false,
          },
        },
        expected_delivery_date: { type: "string", description: "납품(입고) 예정일 YYYY-MM-DD" },
        project_number: { type: "string", description: "관련 프로젝트 번호(예: 26-41)" },
        description: { type: "string", description: "발주 설명(없으면 프로젝트 번호 + 품목명으로 자동)" },
        payment_terms: { type: "string", description: "결제조건(말했으면). 없으면 매입처·회사 기본값" },
        status: { type: "string", enum: ["일반", "수입"], description: "수입 발주면 '수입'. 기본 '일반'" },
        memo: {
          type: "string",
          description:
            "발주서 PDF의 '비고'로 인쇄돼 업체에 그대로 전달된다. 사용자가 메모·비고에 넣으라고 한 문구만 넣는다. 네 해석·확인사항·요청 요약은 넣지 않는다.",
        },
      },
      required: ["vendor", "items"],
      additionalProperties: false,
    },
  },
  {
    name: "draft_inquiry",
    description:
      "신규 영업 인콰이어리 초안(제안 카드)을 만든다. 저장하지 않는다. 고객사를 고객사 목록에서 찾고(못 찾으면 후보), 담당자를 등록 연락처와 맞추며, " +
      "같은 고객사의 진행 중 인콰이어리(existing)와 예상 번호를 준다.",
    input_schema: {
      type: "object",
      properties: {
        customer: { type: "string", description: "고객사 이름(사용자가 말한 그대로)" },
        product_info: { type: "string", description: "제품·프로젝트 정보(예: '배터리 캡 피더 2대')" },
        contact_name: { type: "string", description: "고객 담당자 이름" },
        contact_phone: { type: "string", description: "담당자 전화" },
        contact_email: { type: "string", description: "담당자 이메일" },
        probability: { type: "integer", description: "단계 0~5 (0 미설정, 1 문의, 2 미팅, 3 사양협의, 4 비딩, 5 발주전). 새 문의면 보통 1" },
        status: { type: "string", enum: ["active", "quoted", "won", "lost"], description: "기본 active(진행중)" },
        expected_date: { type: "string", description: "예상일자(발주·결정 예상) YYYY-MM-DD" },
        delivery_date: { type: "string", description: "납품일자 YYYY-MM-DD" },
        product_width: { type: "string", description: "제품 가로 mm" },
        product_depth: { type: "string", description: "제품 세로 mm" },
        product_height: { type: "string", description: "제품 높이 mm" },
        weight: { type: "string", description: "제품 무게 g" },
        material: { type: "string", enum: ["steel", "플라스틱", "고무류"], description: "제품 재질" },
        product_type: { type: "string", description: "제품 종류" },
        industry: { type: "string", enum: ["자동차", "전기", "전자부품", "화장품", "기타"], description: "분야" },
        supply_speed: { type: "string", description: "공급속도 ea/min" },
        region: { type: "string", enum: ["domestic", "overseas"], description: "해외 고객이면 overseas" },
        memo: { type: "string", description: "인콰이어리 목록에 보이는 한 줄 메모(사용자가 메모로 넣으라고 한 경우만)" },
        note: { type: "string", description: "저장 후 메모 이력에 남길 내용 — 사용자가 적은 문의·미팅 내용을 사실 위주로 정리" },
      },
      required: ["customer"],
      additionalProperties: false,
    },
  },
  {
    name: "draft_inquiry_update",
    description:
      "기존 인콰이어리에 메모(이력)를 추가하고 단계·상태·예상일자 등을 바꾸는 제안 카드를 만든다. 저장하지 않는다. " +
      "번호로 찾거나, 고객사(비슷한 이름 포함)·키워드(제품명 등)로 후보를 찾는다. 여러 건이면 카드에서 사용자가 고른다.",
    input_schema: {
      type: "object",
      properties: {
        inquiry_number: { type: "string", description: "인콰이어리 번호(예: 26-41). '41번'처럼 연도 없이 말하면 '41'" },
        customer: { type: "string", description: "고객사 이름(사용자가 말한 그대로)" },
        keyword: { type: "string", description: "제품·건을 가리키는 말(예: '피더', '캡')" },
        note: { type: "string", description: "메모 이력에 남길 내용 — 사용자가 적은 진행 상황을 사실 위주로 정리" },
        probability: { type: "integer", description: "바꿀 단계 0~5(분명할 때만)" },
        status: { type: "string", enum: ["active", "quoted", "won", "lost"], description: "바꿀 상태(분명할 때만)" },
        expected_date: { type: "string", description: "바꿀 예상일자 YYYY-MM-DD" },
        delivery_date: { type: "string", description: "바꿀 납품일자 YYYY-MM-DD" },
        product_info: { type: "string", description: "바꿀 제품정보" },
        memo: { type: "string", description: "목록의 한 줄 메모를 바꿀 때만" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "statement_items",
    description:
      "거래명세표를 만들기 전에 프로젝트의 품목 번호(no)·규격·남은 수량·단가, 계약금액, 단계별 금액, 이미 만든 명세표를 조회한다. " +
      "프로젝트 번호로 찾거나 고객사(+키워드)로 찾는다. 여러 건이면 candidates를 준다.",
    input_schema: {
      type: "object",
      properties: {
        project_numbers: { type: "array", items: { type: "string" }, description: "프로젝트 번호(예: ['26-28']). 합칠 때는 여러 개" },
        customer: { type: "string", description: "고객사 이름(번호를 모를 때, 또는 같은 번호가 여러 건일 때)" },
        keyword: { type: "string", description: "프로젝트 설명에 들어 있는 말" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "draft_statement",
    description:
      "거래명세표 초안(제안 카드)을 만든다. 저장하지 않는다. 품목·남은 수량·단가는 ERP에서 가져오고, 이번 금액과 품목 합의 차이는 NEGO 줄로 자동 계산한다. " +
      "품목은 statement_items가 준 no로 지정한다. 품목 지정을 모두 비우면 남은 품목 전부를 적는다.",
    input_schema: {
      type: "object",
      properties: {
        project_numbers: { type: "array", items: { type: "string" }, description: "프로젝트 번호. 두 프로젝트를 한 장으로 합칠 때는 둘 다" },
        customer: { type: "string", description: "같은 번호의 프로젝트가 여러 건일 때 고객사 이름" },
        date: { type: "string", description: "거래일자 YYYY-MM-DD. 말이 없으면 비움(오늘)" },
        work_name: { type: "string", description: "공사명(사용자가 말한 경우만)" },
        work_no: { type: "string", description: "공사 No.(사용자가 말한 경우만)" },
        amount: { type: "integer", description: "이번 명세표 공급가액(VAT 별도, 원). 사용자가 말한 경우만" },
        only_items: {
          type: "array",
          description: "이번에 납품할 품목만. 나머지는 나중에 납품으로 남는다",
          items: {
            type: "object",
            properties: { no: { type: "integer" }, quantity: { type: "integer", description: "이번 수량. 비우면 남은 수량 전부" } },
            required: ["no"],
            additionalProperties: false,
          },
        },
        later_items: { type: "array", items: { type: "integer" }, description: "나중에 납품할 품목 no" },
        omit_items: { type: "array", items: { type: "integer" }, description: "납품은 했지만 명세표에 적지 않을 품목 no" },
        hide_price_items: { type: "array", items: { type: "integer" }, description: "단가·금액을 '-'로 숨길 품목 no" },
        bundles: {
          type: "array",
          description: "여러 품목을 한 줄로 묶기",
          items: {
            type: "object",
            properties: {
              items: { type: "array", items: { type: "integer" }, description: "묶을 품목 no. 비우면 이번에 납품하는 품목 전부" },
              name: { type: "string", description: "한 줄에 적을 이름" },
              spec: { type: "string", description: "규격 칸에 적을 말" },
              quantity: { type: "integer", description: "수량(세트 수). 기본 1" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
        extra_items: {
          type: "array",
          description: "ERP 품목에 없는 줄을 직접 적을 때",
          items: {
            type: "object",
            properties: { name: { type: "string" }, spec: { type: "string" }, quantity: { type: "integer" }, unit_price: { type: "integer", description: "원화 단가" }, project_number: { type: "string", description: "여러 프로젝트를 합칠 때 이 줄이 속한 프로젝트 번호" } },
            required: ["name"],
            additionalProperties: false,
          },
        },
        stage: { type: "string", enum: ["deposit", "mid", "final"], description: "품목 대신 단계 금액으로 적을 때: 계약금 deposit, 중도금 mid, 잔금 final" },
        stage_item_name: { type: "string", description: "단계 금액일 때 품목 칸에 적을 이름(말했으면)" },
      },
      required: ["project_numbers"],
      additionalProperties: false,
    },
  },
  {
    name: "quotation_info",
    description:
      "견적서를 만들기 전에 조회한다. (1) 인콰이어리와 그 견적들(inquiry_number 또는 customer) (2) 기준 견적·프로젝트의 줄 번호(no)와 단가(base_*) " +
      "(3) 비슷한 지난 견적(similar_customer, similar_item) (4) 판매품목 목록(catalog). 필요한 것을 한 번에 함께 넘길 수 있다.",
    input_schema: {
      type: "object",
      properties: {
        inquiry_number: { type: "string", description: "견적을 붙일 인콰이어리 번호(예: 26-183)" },
        customer: { type: "string", description: "견적을 받을 고객사. 번호를 모를 때, 또는 같은 번호가 여러 건일 때" },
        keyword: { type: "string", description: "인콰이어리 제품정보에 들어 있는 말" },
        base_quote_number: { type: "string", description: "기준으로 삼을 견적 번호(예: Q-26-112-r2)" },
        base_project_number: { type: "string", description: "기준으로 삼을 프로젝트 번호(예: 26-33). 인콰이어리 번호와 모양이 같으니 사용자가 프로젝트라고 했을 때만" },
        base_customer: { type: "string", description: "기준 견적·프로젝트 번호가 여러 건일 때 그 고객사" },
        similar_customer: { type: "string", description: "이 고객사에 낸 지난 견적 찾기" },
        similar_item: { type: "string", description: "이 품목이 들어간 지난 견적 찾기. 품목 코드나 이름의 일부(예: UNI5.0, UNI3.1)" },
        catalog: { type: "boolean", description: "품목을 새로 넣어야 할 때 true: 판매품목 코드·규격·판매가" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "draft_quotation",
    description:
      "견적서 초안(제안 카드)을 만든다. 저장하지 않는다. 기준 견적의 구성에서 줄을 바꾸거나, 판매품목으로 새로 구성한다. 금액·네고·마진은 도구가 계산한다. " +
      "고쳐 달라고 하면 앞에서 넘긴 값에 바뀐 값을 더해 다시 부른다.",
    input_schema: {
      type: "object",
      properties: {
        inquiry_number: { type: "string", description: "견적을 붙일 인콰이어리 번호" },
        customer: { type: "string", description: "번호를 모르거나 같은 번호가 여러 건일 때 고객사" },
        keyword: { type: "string", description: "인콰이어리 제품정보에 들어 있는 말" },
        base_quote_number: { type: "string", description: "기준 견적 번호" },
        base_project_number: { type: "string", description: "기준 프로젝트 번호" },
        base_customer: { type: "string", description: "기준 번호가 여러 건일 때 그 고객사" },
        keep_base_prices: { type: "boolean", description: "다른 고객 견적을 기준으로 하면서 단가까지 그대로 쓰라고 한 경우만 true" },
        multiply_sets: { type: "integer", description: "기준 구성을 몇 세트로 할지(장비 줄 수량에 곱함)" },
        remove_lines: { type: "array", items: { type: "integer" }, description: "기준 견적에서 뺄 줄 no" },
        change_lines: {
          type: "array",
          description: "기준 견적에서 수량·단가를 바꿀 줄",
          items: {
            type: "object",
            properties: { no: { type: "integer" }, quantity: { type: "integer" }, unit_price: { type: "integer", description: "원화 단가" } },
            required: ["no"],
            additionalProperties: false,
          },
        },
        add_items: {
          type: "array",
          description: "판매품목에서 추가할 품목(catalog의 item_code)",
          items: {
            type: "object",
            properties: { item_code: { type: "string" }, quantity: { type: "integer" }, unit_price: { type: "integer", description: "사용자가 말한 경우만" } },
            required: ["item_code"],
            additionalProperties: false,
          },
        },
        custom_items: {
          type: "array",
          description: "판매품목에 없는 품목. 할인 줄이면 unit_price를 음수로",
          items: {
            type: "object",
            properties: {
              name: { type: "string" }, spec: { type: "string" }, quantity: { type: "integer" }, unit_price: { type: "integer" },
              cost_price: { type: "integer", description: "원가(사용자가 말한 경우만)" },
              section: { type: "string", enum: ["FEEDER", "VISION SYSTEM", "ROBOT", "SERVICE"], description: "넣을 섹션. 비우면 맨 아래 추가 항목" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
        total_nego_percent: { type: "number", description: "전체 네고 %" },
        total_nego_amount: { type: "integer", description: "전체 네고 금액(원)" },
        section_nego: {
          type: "array",
          description: "섹션별 네고 %",
          items: {
            type: "object",
            properties: { section: { type: "string", description: "FEEDER, VISION SYSTEM, ROBOT, SERVICE 등" }, percent: { type: "number" } },
            required: ["section", "percent"],
            additionalProperties: false,
          },
        },
        final_amount: { type: "integer", description: "맞출 최종 공급가액(VAT 별도, 원). 네고 금액은 도구가 계산" },
        final_amount_with_vat: { type: "integer", description: "맞출 최종 금액을 부가세 포함으로 말했을 때(원). final_amount와 함께 쓰지 않는다" },
        no_nego: { type: "boolean", description: "수정본에서 지난 네고를 없앨 때 true" },
        round_unit: { type: "integer", enum: [0, 1000, 10000, 100000, 1000000], description: "절사 단위(원). 말한 경우만" },
        delivery_days: { type: "integer", description: "납기 일수. 말한 경우만" },
        quote_name: { type: "string", description: "견적 이름(예: 기본형, 풀옵션). 말한 경우만" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "find_company",
    description:
      "업체명이 정확한지 확인하고 비슷한 이름 후보를 준다(예: '선우하이텍' → '선우하이테크'). 거래처 목록(매입처·고객사)과 발주서·계산서·프로젝트·인콰이어리에 쓰인 이름을 함께 본다. " +
      "score 1 = 법인격·공백만 다른 같은 이름. 각 후보에 어디서 몇 번 쓰였는지(usage)를 준다.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "사용자가 말한 업체명 그대로" },
        kind: { type: "string", enum: ["매입처", "고객사", "전체"], description: "발주·매입이면 매입처, 영업·매출·프로젝트면 고객사. 모르면 전체." },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "vendor_profile",
    description:
      "매입처가 어떤 업체인지 과거 발주로 요약한다: 발주 건수·기간·합계, 자주 발주한 품목, 최근 발주 설명, 거래처 메모. " +
      "vendor 대신 keyword를 주면 그 품목·작업(예: '호퍼', '가공')을 어느 매입처에 발주했는지 업체별로 묶어 준다.",
    input_schema: {
      type: "object",
      properties: {
        vendor: { type: "string", description: "매입처 이름(정확한 표기, 모르면 먼저 find_company)" },
        keyword: { type: "string", description: "품목·작업 키워드(품목명·규격·발주 설명에서 찾음)" },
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

    case "draft_purchase_order":
      return draftPurchaseOrder(input);

    case "draft_inquiry":
      return draftInquiry(input);

    case "draft_inquiry_update":
      return draftInquiryUpdate(input);

    case "statement_items":
      return statementItems(input);

    case "draft_statement":
      return draftStatement(input);

    case "quotation_info":
      return quotationInfo(input);

    case "draft_quotation":
      return draftQuotation(input);

    case "find_company":
      return readOnly((c) => companyLookup(c, String(input?.name ?? ""), input?.kind ?? "전체"));

    case "vendor_profile":
      return readOnly((c) => vendorProfile(c, input ?? {}));

    case "receivables_report":
    case "unissued_invoices_report": {
      // 거래처 조건이 어떤 계산서에도 안 맞으면 빈 결과 대신 비슷한 이름 후보를 돌려준다
      const cust = typeof input?.customer === "string" ? normalizeCompanyName(input.customer) : "";
      if (cust) {
        const miss = await readOnly(async (c) => {
          const names = (await c.query(`SELECT DISTINCT company_name FROM sales_invoices WHERE company_name IS NOT NULL`)).rows;
          if (names.some((r: any) => normalizeCompanyName(r.company_name).includes(cust))) return null;
          return companyLookup(c, input.customer, "고객사");
        });
        if (miss) return { no_match: true, message: `'${input.customer}' 이름의 매출계산서가 없습니다.`, ...miss };
      }
      return name === "receivables_report" ? receivablesReport(input) : unissuedInvoicesReport(input);
    }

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

  if (mediaCount(incoming) > MAX_MEDIA_BLOCKS) {
    return res.status(400).json({ message: `한 대화에 이미지·PDF는 ${MAX_MEDIA_BLOCKS}개까지입니다. [새 대화]로 시작해 주세요.` });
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

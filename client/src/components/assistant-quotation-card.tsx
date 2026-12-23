// AI 비서가 만든 견적서 초안 카드.
// AI는 초안만 만든다. 저장(POST /api/quotations/from-draft)과 메일 발송(POST /api/quotations/:id/send-email)은
// 사용자가 이 카드의 버튼을 눌러야만 실행된다. 금액 계산은 견적 화면·PDF와 같은 공용 함수를 쓴다.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, Loader2, Mail, Plus, Trash2 } from "lucide-react";
import { draftProblems, draftTotals, lineAmount, sectionOf, type QuoteDraftItem, type QuoteDraftState } from "@shared/quotation-draft";

export type QuotationDraft = {
  kind: "quotation";
  id: string;
  inquiry: { id: string; number: string; customer: string; product: string | null; contactName: string | null; companyName: string | null; email: string | null };
  contacts: Array<{ name: string | null; email: string }>;
  base: string | null;
  state: QuoteDraftState;
  numberPreview: string;
  warnings: string[];
};

// 저장·발송 결과는 대화 기록과 따로 보관(새로고침해도 '저장됨'이 유지되게) — 다른 초안 카드와 같은 저장소.
// 카드에서 고친 값도 함께 남겨, 저장 뒤 카드가 처음 초안이 아니라 저장된 내용을 보여준다.
type Saved = { quotationId: string; quoteNumber: string; state: QuoteDraftState; sentTo?: string };
const SAVED_KEY = "assistant-proposals-v1";
function loadSaved(id: string): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) || "{}")[id]?.quotation ?? null;
  } catch {
    return null;
  }
}
function storeSaved(id: string, quotation: Saved) {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED_KEY) || "{}");
    all[id] = { quotation };
    localStorage.setItem(SAVED_KEY, JSON.stringify(all));
  } catch {}
}

const won = (n: number) => Math.round(n || 0).toLocaleString("ko-KR");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cell = "h-6 text-xs border-0 px-1";

function MoneyInput({ value, onChange, negative, ...rest }: { value: number; onChange: (n: number) => void; negative?: boolean; disabled?: boolean; className?: string; "aria-label"?: string; "data-testid"?: string }) {
  // "-"만 친 상태를 잃지 않게 글자를 따로 들고 있는다
  const [raw, setRaw] = useState<string | null>(null);
  return (
    <Input
      inputMode="numeric"
      {...rest}
      value={raw ?? (value ? won(value) : "")}
      placeholder="0"
      onChange={(e) => {
        const minus = negative && e.target.value.trim().startsWith("-");
        const n = Math.min(2_000_000_000, Number(e.target.value.replace(/[^\d]/g, "")) || 0);
        setRaw(minus && !n ? "-" : null);
        onChange(minus ? -n : n);
      }}
      onBlur={() => setRaw(null)}
    />
  );
}

export function QuotationDraftCard({ draft }: { draft: QuotationDraft }) {
  const [saved, setSaved] = useState<Saved | null>(() => loadSaved(draft.id));
  const [s, setS] = useState<QuoteDraftState>(() => loadSaved(draft.id)?.state ?? draft.state);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"save" | "mail" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const [mail, setMail] = useState({ to: "", cc: "", subject: "", body: "" });
  const { data: settings } = useQuery<any>({ queryKey: ["/api/company-settings"] });

  useEffect(() => {
    const x = loadSaved(draft.id);
    setSaved(x);
    setS(x?.state ?? draft.state);
  }, [draft.id]);

  const locked = !!saved;
  const t = useMemo(() => draftTotals(s), [s]);
  const problems = useMemo(() => draftProblems(s), [s]);
  const sections = useMemo(() => Array.from(new Set(s.items.filter((i) => !i.isAdjustment).map(sectionOf))), [s.items]);

  const edit = (patch: Partial<QuoteDraftState>) => {
    setConfirming(false); // 고치면 확인을 다시 받는다
    setS((x) => ({ ...x, ...patch }));
  };
  const setItem = (idx: number, patch: Partial<QuoteDraftItem>) => edit({ items: s.items.map((x, i) => (i === idx ? { ...x, ...patch } : x)) });
  const setNego = (patch: Partial<QuoteDraftState["nego"]>) => edit({ nego: { ...s.nego, ...patch } });

  function keep(x: Saved) {
    storeSaved(draft.id, x);
    setSaved(x);
  }
  const refresh = () => queryClient.invalidateQueries({ predicate: (q) => /^\/api\/(inquiries|quotations)/.test(String(q.queryKey[0] ?? "")) });

  async function save() {
    setBusy("save");
    setError(null);
    try {
      const r = await (await apiRequest("POST", "/api/quotations/from-draft", { draftId: draft.id, state: s })).json();
      keep({ quotationId: r.id, quoteNumber: r.quoteNumber, state: s });
      setConfirming(false);
      refresh();
    } catch (e: any) {
      setError(e.message || "저장 실패");
    } finally {
      setBusy(null);
    }
  }

  // 견적 화면의 [이메일 전송]과 같은 기본값
  function openMail() {
    if (!saved) return;
    const company = draft.inquiry.companyName || draft.inquiry.customer || "고객";
    const template = settings?.emailTemplate as string | undefined;
    setMail({
      to: draft.inquiry.email || (draft.contacts.length === 1 ? draft.contacts[0].email : ""),
      cc: settings?.autoCc || "",
      subject: `[에이아이엠-견적서] ${saved.quoteNumber}`,
      body: template
        ? template
            .replace(/\{고객명\}/g, company)
            .replace(/\{이름\}/g, draft.inquiry.contactName || "")
            .replace(/\{견적번호\}/g, saved.quoteNumber)
            .replace(/\{견적이름\}/g, draft.inquiry.product || "")
        : `안녕하세요, ${company}님.\n\n요청하신 견적서를 첨부드립니다.\n\n견적번호: ${saved.quoteNumber}\n\n검토 후 궁금하신 사항이 있으시면 언제든 연락 주시기 바랍니다.\n\n감사합니다.`,
    });
    setError(null);
    setMailOpen(true);
  }

  async function send() {
    if (!saved) return;
    setBusy("mail");
    setError(null);
    try {
      await apiRequest("POST", `/api/quotations/${saved.quotationId}/send-email`, { ...mail, to: mail.to.trim(), cc: mail.cc || undefined });
      keep({ ...saved, sentTo: mail.to.trim() });
      setMailOpen(false);
      refresh();
    } catch (e: any) {
      setError(e.message || "발송 실패");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="border rounded-lg bg-background text-sm" data-testid={`card-quotation-draft-${draft.id}`}>
      <div className="flex items-center gap-2 px-3 py-2 border-b bg-muted/40 rounded-t-lg">
        <FileText className="h-4 w-4" />
        <strong>견적서 {saved ? "" : "초안"}</strong>
        {saved ? (
          <span className="ml-auto flex items-center gap-1 text-green-700 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5" />
            저장됨 {saved.quoteNumber}
            {saved.sentTo && ` · 메일 발송 ${saved.sentTo}`}
          </span>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">저장 전 · 예상 번호 {draft.numberPreview}</span>
        )}
      </div>

      <div className="p-3 space-y-2 text-xs">
        <div>
          <strong className="text-sm">{draft.inquiry.number}</strong> {draft.inquiry.customer}
          {draft.inquiry.product && <span className="text-muted-foreground"> · {draft.inquiry.product}</span>}
          {draft.base && <span className="text-muted-foreground"> · {draft.base} 기준</span>}
        </div>

        {!saved && draft.warnings.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5 space-y-0.5 text-amber-950">
            {draft.warnings.map((w, i) => (
              <div key={i} className="flex gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                {w}
              </div>
            ))}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full border-collapse min-w-[420px]">
            <thead>
              <tr className="bg-muted">
                <th className="border px-1 py-1 text-left">품목 · 규격</th>
                <th className="border px-1 py-1 w-12">수량</th>
                <th className="border px-1 py-1 w-24">단가</th>
                <th className="border px-1 py-1 w-24 text-right">금액</th>
                {!locked && <th className="border w-6" />}
              </tr>
            </thead>
            <tbody>
              {s.items.map((it, idx) => {
                const sec = it.isAdjustment ? "추가/할인" : sectionOf(it);
                const prev = s.items[idx - 1];
                const head = !prev || (prev.isAdjustment ? "추가/할인" : sectionOf(prev)) !== sec;
                return [
                  head && (
                    <tr key={`h${idx}`} className="bg-muted/40">
                      <td colSpan={locked ? 4 : 5} className="border px-1.5 py-0.5 font-medium text-[11px]">
                        {sec}
                      </td>
                    </tr>
                  ),
                  <tr key={idx} className="align-top" data-testid={`row-quotation-draft-${idx}`}>
                    <td className="border p-0.5">
                      <Input className={cell} aria-label="품목" value={it.itemName} disabled={locked} placeholder="품목" onChange={(e) => setItem(idx, { itemName: e.target.value })} />
                      {(!locked || it.spec) && (
                        <Input
                          className={`${cell} text-muted-foreground`}
                          aria-label="규격"
                          value={it.spec ?? ""}
                          disabled={locked}
                          placeholder="규격"
                          title={it.spec ?? ""}
                          onChange={(e) => setItem(idx, { spec: e.target.value || null })}
                        />
                      )}
                    </td>
                    <td className="border p-0.5">
                      <Input
                        type="number"
                        min={1}
                        aria-label="수량"
                        className={`${cell} text-right`}
                        value={it.quantity || ""}
                        disabled={locked}
                        onChange={(e) => setItem(idx, { quantity: Math.max(0, parseInt(e.target.value) || 0) })}
                      />
                    </td>
                    <td className="border p-0.5">
                      <MoneyInput
                        aria-label="단가"
                        className={`${cell} text-right ${!it.unitPrice && !locked ? "bg-red-50" : ""}`}
                        value={it.unitPrice}
                        negative={it.isAdjustment}
                        disabled={locked}
                        onChange={(n) => setItem(idx, { unitPrice: n })}
                      />
                    </td>
                    <td className="border px-1 py-1 text-right whitespace-nowrap">{won(lineAmount(it))}</td>
                    {!locked && (
                      <td className="border text-center">
                        <button type="button" className="p-0.5 hover:text-red-600" onClick={() => edit({ items: s.items.filter((_, i) => i !== idx) })} title="품목 삭제" aria-label="품목 삭제">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </td>
                    )}
                  </tr>,
                ];
              })}
            </tbody>
          </table>
          {!locked && (
            <button
              type="button"
              className="mt-1 flex items-center gap-1 text-muted-foreground hover:text-foreground"
              title="목록에 없는 항목이나 할인(음수 단가)을 적습니다"
              onClick={() =>
                edit({ items: [...s.items, { itemCode: null, itemName: "", spec: null, quantity: 1, unitPrice: 0, costPrice: 0, category1: "추가", category2: null, isAdjustment: true }] })
              }
              data-testid="button-quotation-draft-add"
            >
              <Plus className="h-3 w-3" />
              추가/할인 줄
            </button>
          )}
        </div>

        {!locked && (
          <div className="border rounded-md px-2 py-1.5 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-muted-foreground w-14">섹션 네고</span>
              {sections.map((sec) => (
                <label key={sec} className="flex items-center gap-1">
                  {sec}
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    className="h-6 w-14 text-xs text-right px-1"
                    value={s.nego.categoryDiscounts[sec] || ""}
                    placeholder="0"
                    onChange={(e) => setNego({ categoryDiscounts: { ...s.nego.categoryDiscounts, [sec]: Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)) } })}
                  />
                  %
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-muted-foreground w-14">전체 네고</span>
              {s.nego.totalNegoType === "pct" ? (
                <Input
                  type="number"
                  min={0}
                  max={100}
                  aria-label="전체 네고"
                  className="h-6 w-28 text-xs text-right px-1"
                  value={s.nego.totalNegoValue || ""}
                  placeholder="0"
                  onChange={(e) => setNego({ totalNegoValue: Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)) })}
                  data-testid="input-quotation-draft-nego"
                />
              ) : (
                <MoneyInput aria-label="전체 네고" className="h-6 w-28 text-xs text-right px-1" value={s.nego.totalNegoValue} onChange={(n) => setNego({ totalNegoValue: n })} data-testid="input-quotation-draft-nego" />
              )}
              <select
                className="h-6 border rounded-md px-1 bg-background"
                aria-label="전체 네고 단위"
                value={s.nego.totalNegoType}
                onChange={(e) => setNego({ totalNegoType: e.target.value as "pct" | "amt", totalNegoValue: 0 })}
              >
                <option value="pct">%</option>
                <option value="amt">원</option>
              </select>
              <span className="text-muted-foreground ml-2">절사</span>
              <select
                className="h-6 border rounded-md px-1 bg-background"
                aria-label="절사 단위"
                value={s.nego.truncUnit}
                onChange={(e) => setNego({ truncUnit: Number(e.target.value) })}
                data-testid="select-quotation-draft-trunc"
              >
                <option value={0}>없음</option>
                <option value={1000}>천원</option>
                <option value={10000}>만원</option>
                <option value={100000}>십만원</option>
                <option value={1000000}>백만원</option>
              </select>
            </div>
          </div>
        )}

        <div className="ml-auto w-full max-w-[280px] space-y-0.5 tabular-nums">
          <div className="flex justify-between">
            <span className="text-muted-foreground">품목 합계</span>
            <span>{won(t.supplyAmount)}원</span>
          </div>
          {t.actualDiscount > 0 && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">할인 (네고·절사)</span>
              <span className="text-red-600">
                -{won(t.actualDiscount)}원 ({((t.actualDiscount / t.supplyAmount) * 100).toFixed(1)}%)
              </span>
            </div>
          )}
          <div className="flex justify-between font-semibold">
            <span>최종 공급가액</span>
            <span data-testid="text-quotation-draft-final">{won(t.afterDiscount)}원</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">부가세 포함</span>
            <span>{won(t.total)}원</span>
          </div>
          <div className="flex justify-between text-[11px] text-muted-foreground" title="견적서에는 인쇄되지 않습니다">
            <span>마진 (내부용)</span>
            <span className={t.margin < 0 ? "text-red-600" : ""}>
              {won(t.margin)}원{t.afterDiscount > 0 && ` · ${((t.margin / t.afterDiscount) * 100).toFixed(1)}%`}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-[60px_1fr] gap-x-2 gap-y-1.5 items-center">
          <span className="text-muted-foreground">견적일자</span>
          <div className="flex items-center gap-2">
            <Input type="date" className="h-7 text-xs w-36" aria-label="견적일자" value={s.quoteDate} disabled={locked} onChange={(e) => edit({ quoteDate: e.target.value })} />
            <span className="text-muted-foreground">납기</span>
            <Input
              type="number"
              min={1}
              max={999}
              aria-label="납기"
              className="h-7 w-16 text-xs text-right"
              value={s.deliveryDays ?? ""}
              disabled={locked}
              onChange={(e) => edit({ deliveryDays: Math.min(999, parseInt(e.target.value) || 0) || null })}
              data-testid="input-quotation-draft-days"
            />
            일
          </div>
          <span className="text-muted-foreground">견적 이름</span>
          <Input className="h-7 text-xs" aria-label="견적 이름" value={s.quoteName} disabled={locked} placeholder="예: 기본형, 풀옵션 (비워도 됩니다)" onChange={(e) => edit({ quoteName: e.target.value })} />
        </div>
        <details>
          <summary className="cursor-pointer text-muted-foreground">비고 (견적서에 인쇄됩니다)</summary>
          <Textarea className="text-xs min-h-[110px] mt-1" aria-label="비고" value={s.notes} disabled={locked} onChange={(e) => edit({ notes: e.target.value })} />
        </details>

        {error && <div className="text-red-600 bg-red-50 rounded px-2 py-1">{error}</div>}

        {!saved && !confirming && (
          <div className="flex items-center gap-2">
            <Button size="sm" className="h-7 text-xs" disabled={problems.length > 0} onClick={() => setConfirming(true)} data-testid="button-quotation-draft-save">
              견적서 저장
            </Button>
            {problems.length > 0 && <span className="text-[11px] text-red-600">{problems.join(" ")}</span>}
          </div>
        )}
        {!saved && confirming && (
          <div className="border border-primary/40 bg-primary/5 rounded-md px-2 py-2 space-y-1.5" data-testid="box-quotation-draft-confirm">
            <div>
              <strong>
                {draft.inquiry.number} {draft.inquiry.customer} · 최종 공급가액 {won(t.afterDiscount)}원
              </strong>
              <br />
              인콰이어리에 작성중 견적서로 저장됩니다. 메일은 아직 보내지 않습니다.
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="h-7 text-xs" onClick={save} disabled={!!busy} data-testid="button-quotation-draft-confirm">
                {busy === "save" && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}저장 확인
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setConfirming(false)} disabled={!!busy}>
                취소
              </Button>
            </div>
          </div>
        )}

        {saved && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <a href={`/api/quotations/${saved.quotationId}/download/pdf?inline=1`} target="_blank" rel="noreferrer" data-testid="link-quotation-draft-pdf">
                <FileText className="h-3 w-3 mr-1" />
                PDF 보기
              </a>
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <a href={`/inquiries?detail=${draft.inquiry.id}&tab=quotation&quote=${saved.quotationId}`} data-testid="link-quotation-draft-open">
                <ExternalLink className="h-3 w-3 mr-1" />
                {saved.sentTo ? "견적 화면 열기" : "견적 화면에서 고치기"}
              </a>
            </Button>
            {!mailOpen && (
              <Button size="sm" className="h-7 text-xs" onClick={openMail} data-testid="button-quotation-draft-mail">
                <Mail className="h-3 w-3 mr-1" />
                {saved.sentTo ? "메일 다시 보내기" : "메일 보내기"}
              </Button>
            )}
          </div>
        )}

        {saved && mailOpen && (
          <div className="border rounded-md p-2 space-y-1.5" data-testid="form-quotation-draft-mail">
            <div className="grid grid-cols-[50px_1fr] gap-x-2 gap-y-1 items-center">
              <span className="text-muted-foreground">받는 분</span>
              <Input className="h-7 text-xs" aria-label="받는 분" value={mail.to} placeholder="이메일 주소" onChange={(e) => setMail((m) => ({ ...m, to: e.target.value }))} data-testid="input-quotation-draft-mail-to" />
              {draft.contacts.length > 0 && (
                <>
                  <span />
                  <div className="flex flex-wrap gap-1">
                    {draft.contacts.map((c) => (
                      <button
                        key={c.email + c.name}
                        type="button"
                        className={`border rounded px-1.5 py-0.5 ${mail.to === c.email ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}
                        onClick={() => setMail((m) => ({ ...m, to: c.email }))}
                      >
                        {c.name ? `${c.name} (${c.email})` : c.email}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <span className="text-muted-foreground">참조</span>
              <Input className="h-7 text-xs" aria-label="참조" value={mail.cc} onChange={(e) => setMail((m) => ({ ...m, cc: e.target.value }))} />
              <span className="text-muted-foreground">제목</span>
              <Input className="h-7 text-xs" aria-label="제목" value={mail.subject} onChange={(e) => setMail((m) => ({ ...m, subject: e.target.value }))} />
            </div>
            <Textarea className="text-xs min-h-[130px]" aria-label="본문" value={mail.body} onChange={(e) => setMail((m) => ({ ...m, body: e.target.value }))} />
            <div className="text-[11px] text-muted-foreground">
              견적서 PDF({saved.quoteNumber})가 첨부됩니다. 보내면 견적이 '발송'으로 잠기고, 인콰이어리 판매가에 반영되며, 구글 캘린더에 기록됩니다.
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="h-7 text-xs" onClick={send} disabled={!!busy || !EMAIL.test(mail.to.trim())} data-testid="button-quotation-draft-send">
                {busy === "mail" ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Mail className="h-3 w-3 mr-1" />}
                보내기
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setMailOpen(false)} disabled={!!busy}>
                취소
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

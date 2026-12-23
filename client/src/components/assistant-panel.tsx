// AI 비서 대화 패널 (헤더 버튼 → 오른쪽 시트)
// 대화 기록(API 원본 messages)은 클라이언트가 보관하고 매 요청마다 서버에 통째로 보낸다.
import { useEffect, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Sparkles, Send, RotateCcw, Loader2, Paperclip, X, FileText, ImageIcon } from "lucide-react";
import { queryClient } from "@/lib/queryClient";
import { PurchaseOrderDraftCard, type PoDraft } from "./assistant-po-card";
import { InquiryDraftCard, InquiryUpdateCard, type InquiryDraft, type InquiryUpdateDraft } from "./assistant-inquiry-card";
import { StatementDraftCard, type StatementDraft } from "./assistant-statement-card";
import { QuotationDraftCard, type QuotationDraft } from "./assistant-quotation-card";
import {
  ACCEPT,
  LIMITS,
  formatBytes,
  historyAttachmentBytes,
  prepareAttachment,
  readUserBlocks,
  stripForStorage,
  toBlocks,
  type Attachment,
  type ShownAttachment,
} from "./assistant-attachments";

type ApiBlock = { type: string; text?: string; content?: unknown; source?: any };
type ApiMessage = { role: "user" | "assistant"; content: string | ApiBlock[] };
type Bubble =
  | { role: "user"; text: string; attachments: ShownAttachment[] }
  | { role: "assistant"; text: string }
  | { role: "card"; draft: Draft };
type Mode = "fast" | "precise";
type Draft = PoDraft | InquiryDraft | InquiryUpdateDraft | StatementDraft | QuotationDraft;
const DRAFT_KINDS = ["purchase_order", "inquiry", "inquiry_update", "statement", "quotation"];
type Usage = {
  configured: boolean;
  current: { month: string; calls: number; cost_usd: number };
  previous: { month: string; calls: number; cost_usd: number } | null;
};

const STORAGE_KEY = "assistant-history-v1";
const MODE_KEY = "assistant-mode-v1";

// 답변 끝의 특수 줄을 떼어 낸다(순서 무관):
//  "[정밀검토 추천] 이유" → Sonnet 다시 보기 버튼
//  "[업체 선택] A | B | C" → 업체 선택 버튼
const TAIL_RE = /\n?[ \t]*\[(정밀검토 추천|업체 선택)\][ \t]*([^\n]*)\s*$/;
function splitTail(text: string): { clean: string; hint: string | null; choices: string[] } {
  let clean = text;
  let hint: string | null = null;
  let choices: string[] = [];
  for (let k = 0; k < 2; k++) {
    const m = clean.match(TAIL_RE);
    if (!m) break;
    if (m[1] === "정밀검토 추천") hint = m[2].trim() || "정확도가 중요한 답변입니다.";
    else choices = m[2].split("|").map((s) => s.trim()).filter(Boolean).slice(0, 8);
    clean = clean.slice(0, m.index).trim();
  }
  return { clean, hint, choices };
}

// 사용자가 직접 보낸 메시지(문자열, 또는 첨부+글자 블록) — 도구 결과(tool_result) 묶음과 구분
function isTyped(m: ApiMessage): boolean {
  return m.role === "user" && (typeof m.content === "string" || !m.content.some((b) => b.type === "tool_result"));
}

function modelLabel(model: string): string {
  if (model.includes("haiku")) return "Haiku(빠름)";
  if (model.includes("sonnet")) return "Sonnet(정밀)";
  return model;
}

const EXAMPLES = [
  "플로우에 방진고무 20개 발주서 만들어줘. 납기 다음 주 금요일",
  "엘로이텍 이지현 님 전화 — 캡 정렬 피더 2대 문의, 1월 말 견적 요청",
  "26-179 견적 수정본, 1,500만원에 맞춰줘",
  "26-28 거래명세표 만들어줘",
  "미수금 정리해줘",
  "가격이 이상하게 들어간 부품 찾아줘",
  "1년 넘게 발주 안 한 부품 목록 보여줘",
  "발주 많이 한 매입처 상위 10곳",
];

function loadHistory(): ApiMessage[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

// 초안 도구 결과(tool_result)에 담긴 제안 카드 데이터
function draftOf(block: ApiBlock): Draft | null {
  if (block.type !== "tool_result" || typeof block.content !== "string" || !block.content.startsWith("{")) return null;
  try {
    const d = JSON.parse(block.content)?.proposal;
    return DRAFT_KINDS.includes(d?.kind) ? d : null;
  } catch {
    return null;
  }
}

// 화면에 보여줄 말풍선만 추린다(도구 호출·결과 블록은 숨김). 초안 카드는 그 다음 AI 답변 아래에 붙인다.
function bubbles(history: ApiMessage[]): Bubble[] {
  const out: Bubble[] = [];
  let pending: Draft[] = [];
  const flush = () => {
    for (const d of pending) out.push({ role: "card", draft: d });
    pending = [];
  };
  for (const m of history) {
    if (m.role === "user" && Array.isArray(m.content) && !isTyped(m)) {
      for (const b of m.content) {
        const d = draftOf(b);
        if (d) pending.push(d);
      }
      continue;
    }
    if (m.role === "user" && Array.isArray(m.content)) {
      flush();
      const { text, attachments } = readUserBlocks(m.content);
      out.push({ role: "user", text: text.replace(/^\[오늘: [^\]]*\]\n?/, "").trim(), attachments });
      continue;
    }
    // 도구를 부르는 중간 응답에 붙은 메모(예: "Group by vendor_id...")는 최종 답이 아니므로 숨긴다
    if (m.role === "assistant" && Array.isArray(m.content) && m.content.some((b) => b.type === "tool_use")) continue;
    const text =
      typeof m.content === "string"
        ? m.content
        : m.content.filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n");
    // 서버가 질문 앞에 붙인 "[오늘: YYYY-MM-DD]"는 화면에서 숨긴다
    const clean = m.role === "user" ? text.replace(/^\[오늘: [^\]]*\]\n?/, "") : text;
    if (m.role === "user") flush();
    if (clean.trim())
      out.push(m.role === "user" ? { role: "user", text: clean.trim(), attachments: [] } : { role: "assistant", text: clean.trim() });
    if (m.role === "assistant") flush();
  }
  flush();
  return out;
}

// ── 아주 작은 마크다운 렌더러: 표, **굵게**, 목록, 줄바꿈 ──
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
  );
}

function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i].trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div key={`t${i}`} className="overflow-x-auto my-2">
          <table className="text-xs border-collapse">
            <thead>
              <tr>{head?.map((c, k) => <th key={k} className="border px-2 py-1 bg-muted text-left font-medium whitespace-nowrap">{inline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {body.map((r, j) => (
                <tr key={j}>{r.map((c, k) => <td key={k} className="border px-2 py-1 whitespace-nowrap">{inline(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={`l${i}`} className="list-disc pl-5 my-1 space-y-0.5">
          {items.map((t, k) => <li key={k}>{inline(t)}</li>)}
        </ul>,
      );
      continue;
    }
    blocks.push(line.trim() ? <p key={`p${i}`} className="my-1">{inline(line)}</p> : <div key={`b${i}`} className="h-1" />);
    i++;
  }
  return <div className="text-sm leading-relaxed">{blocks}</div>;
}

export function AssistantPanel() {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<ApiMessage[]>(loadHistory);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 서버 안내 문구(거절·중단 등) — 대화 기록에는 넣지 않는다
  const [notice, setNotice] = useState<string | null>(null);
  // 기본은 빠른 모드(Haiku). 정밀 모드(Sonnet)는 직접 켜거나 추천 버튼으로 한 번만 쓸 수 있다.
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === "precise" ? "precise" : "fast"));
  const [lastInfo, setLastInfo] = useState<{ model: string; costUsd: number } | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const { data: usage } = useQuery<Usage>({ queryKey: ["/api/assistant/usage"], enabled: open });

  useEffect(() => {
    // 이미지·PDF 원본은 저장하지 않는다(브라우저 저장 한도). 새로고침하면 이름만 남는다.
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stripForStorage(history)));
    } catch {
      /* 저장 한도 초과 — 화면의 대화는 그대로 */
    }
  }, [history]);

  async function addFiles(files: File[]) {
    if (!files.length || busy) return;
    setError(null);
    if (attachments.length + files.length > LIMITS.perMessage) {
      setError(`한 번에 ${LIMITS.perMessage}개까지 첨부할 수 있습니다.`);
      return;
    }
    setPreparing(true);
    const added: Attachment[] = [];
    try {
      for (const f of files) added.push(await prepareAttachment(f));
    } catch (e: any) {
      setError(e.message || "첨부하지 못했습니다.");
    } finally {
      setPreparing(false);
    }
    if (!added.length) return;
    const total =
      historyAttachmentBytes(history) +
      [...attachments, ...added].reduce((s, a) => s + (a.kind === "text" ? 0 : a.bytes), 0);
    if (total > LIMITS.conversationBytes) {
      setError(
        `이 대화에 쌓인 첨부가 너무 큽니다(${formatBytes(total)} / ${formatBytes(LIMITS.conversationBytes)}). [새 대화]로 시작한 뒤 다시 넣어 주세요.`,
      );
      return;
    }
    setAttachments((prev) => [...prev, ...added]);
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.files ?? []);
    if (!files.length) return;
    // 엑셀 셀을 복사하면 글자와 그림이 함께 들어온다 → 글자가 있으면 글자로 붙여넣기
    if (e.clipboardData.getData("text/plain").trim()) return;
    e.preventDefault();
    addFiles(files);
  }

  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history, busy, open]);

  async function send(text: string, atts: Attachment[] = attachments) {
    const q = text.trim();
    if ((!q && !atts.length) || busy || preparing) return;
    const content = atts.length ? (toBlocks(atts, q) as ApiBlock[]) : q;
    await run([...history, { role: "user", content }], mode, q, atts);
  }

  // 마지막 질문을 정밀 모드로 다시: 마지막 사용자 질문까지만 남기고 그 뒤(빠른 모드 답·도구 호출)는 버린다
  async function rerunPrecise() {
    if (busy) return;
    let cut = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      if (isTyped(history[i])) {
        cut = i;
        break;
      }
    }
    if (cut < 0) return;
    await run(history.slice(0, cut + 1), "precise", null, []);
  }

  async function run(next: ApiMessage[], runMode: Mode, typed: string | null, sentAtts: Attachment[]) {
    const prev = history;
    setHistory(next);
    setInput("");
    setAttachments([]);
    setError(null);
    setNotice(null);
    setLastInfo(null);
    setBusy(true);
    try {
      const res = await fetch("/api/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ messages: next, mode: runMode }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 413) throw new Error("보낼 내용(첨부 포함)이 너무 큽니다. 첨부를 줄이거나 [새 대화]로 시작해 주세요.");
      if (!res.ok) throw new Error(data.message || `오류 (${res.status})`);
      // 서버가 돌려준 전체 기록(도구 호출 포함)으로 교체.
      // 거절·중단처럼 대화 기록에 없는 안내 문구는 notice로 따로 보여준다.
      const serverHistory: ApiMessage[] = data.messages;
      const shownNow = bubbles(serverHistory);
      const lastShown = [...shownNow].reverse().find((b) => b.role !== "card");
      const reply = String(data.reply || "").trim();
      setHistory(serverHistory);
      setNotice(reply && !(lastShown && lastShown.role === "assistant" && lastShown.text === reply) ? reply : null);
      setLastInfo({ model: String(data.model || ""), costUsd: Number(data.costUsd || 0) });
      queryClient.invalidateQueries({ queryKey: ["/api/assistant/usage"] });
    } catch (e: any) {
      setError(e.message || "요청 실패");
      setHistory(prev); // 실패하면 보내기 전 상태로 되돌려서 다시 보낼 수 있게
      if (typed) setInput(typed);
      if (sentAtts.length) setAttachments(sentAtts);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setHistory([]);
    setAttachments([]);
    setNotice(null);
    setError(null);
    setLastInfo(null);
  }

  const shown = bubbles(history);
  let lastAssistantIdx = -1;
  shown.forEach((b, i) => {
    if (b.role === "assistant") lastAssistantIdx = i;
  });

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          className="relative p-1.5 rounded-md hover:bg-accent transition-colors flex items-center gap-1"
          data-testid="button-assistant"
          title="AI 비서"
        >
          <Sparkles className="h-4 w-4 text-muted-foreground" />
          <span className="text-xs text-muted-foreground hidden sm:inline">AI 비서</span>
        </button>
      </SheetTrigger>
      <SheetContent side="right" className="w-full sm:max-w-[640px] p-0 flex flex-col gap-0">
        <SheetHeader className="p-3 border-b space-y-1">
          <div className="flex items-center gap-2 pr-6">
            <SheetTitle className="text-base">AI 비서</SheetTitle>
            <span className="text-[11px] text-muted-foreground">조회·분석 · 문서 초안</span>
            <div className="ml-2 flex rounded-md border text-[11px] overflow-hidden" data-testid="toggle-assistant-mode">
              {(["fast", "precise"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  disabled={busy}
                  className={`px-2 py-0.5 ${mode === m ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}
                  title={m === "fast" ? "Haiku: 빠르고 저렴 (기본)" : "Sonnet: 더 정확, 비용 약 20배"}
                >
                  {m === "fast" ? "빠름" : "정밀"}
                </button>
              ))}
            </div>
            <Button variant="ghost" size="sm" className="ml-auto h-7 text-xs" onClick={reset} disabled={busy} data-testid="button-assistant-reset">
              <RotateCcw className="h-3 w-3 mr-1" />새 대화
            </Button>
          </div>
          {usage && (
            <div className="text-[11px] text-muted-foreground" data-testid="text-assistant-usage">
              이번 달 사용 <strong>${usage.current.cost_usd.toFixed(2)}</strong> ({usage.current.calls}회 호출)
              {usage.previous && <> · 지난달 ${usage.previous.cost_usd.toFixed(2)}</>}
              {!usage.configured && <span className="text-red-500"> · API 키 미설정</span>}
            </div>
          )}
        </SheetHeader>

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {shown.length === 0 && !busy && (
            <div className="text-sm text-muted-foreground space-y-2">
              <p>ERP 데이터를 조회·분석하고, 발주서·인콰이어리·견적서·거래명세표는 초안 카드로 만들어 드립니다. 저장과 메일 발송은 카드의 버튼을 눌러야만 실행됩니다.</p>
              <p className="text-xs">
                캡처(Ctrl+V)·PDF·엑셀을 넣고 물어볼 수도 있습니다. 이미지는 자동으로 줄여서 보내며, 한 번에 {LIMITS.perMessage}개, PDF는{" "}
                {formatBytes(LIMITS.pdfBytes)}까지입니다.
              </p>
              <div className="flex flex-col gap-1.5">
                {EXAMPLES.map((ex) => (
                  <button key={ex} className="text-left text-xs border rounded-md px-2 py-1.5 hover:bg-accent" onClick={() => send(ex)}>
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
          {shown.map((b, i) =>
            b.role === "card" ? (
              b.draft.kind === "inquiry" ? (
                <InquiryDraftCard key={b.draft.id} draft={b.draft} />
              ) : b.draft.kind === "inquiry_update" ? (
                <InquiryUpdateCard key={b.draft.id} draft={b.draft} />
              ) : b.draft.kind === "statement" ? (
                <StatementDraftCard key={b.draft.id} draft={b.draft} />
              ) : b.draft.kind === "quotation" ? (
                <QuotationDraftCard key={b.draft.id} draft={b.draft} />
              ) : (
                <PurchaseOrderDraftCard key={b.draft.id} draft={b.draft} />
              )
            ) : b.role === "user" ? (
              <div key={i} className="flex flex-col items-end gap-1">
                {b.attachments.length > 0 && (
                  <div className="flex flex-wrap justify-end gap-1.5 max-w-[85%]">
                    {b.attachments.map((a, k) =>
                      a.kind === "image" && a.src ? (
                        <a key={k} href={a.src} target="_blank" rel="noreferrer" title={a.name}>
                          <img src={a.src} alt={a.name} className="h-20 max-w-[160px] object-cover rounded-md border" />
                        </a>
                      ) : (
                        <span key={k} className="inline-flex items-center gap-1 text-[11px] border rounded-md px-2 py-1 bg-background text-muted-foreground">
                          {a.kind === "image" ? <ImageIcon className="h-3 w-3" /> : <FileText className="h-3 w-3" />}
                          {a.name}
                          {a.kind === "gone" && " (새로고침으로 원본 없음)"}
                        </span>
                      ),
                    )}
                  </div>
                )}
                {b.text && (
                  <div className="bg-primary text-primary-foreground rounded-lg px-3 py-2 text-sm max-w-[85%] whitespace-pre-wrap">{b.text}</div>
                )}
              </div>
            ) : (
              (() => {
                const { clean, hint, choices } = splitTail(b.text);
                const isLast = i === lastAssistantIdx;
                return (
                  <div key={i} className="space-y-1.5">
                    <div className="bg-muted/50 rounded-lg px-3 py-2 max-w-full">
                      <Markdown text={clean} />
                    </div>
                    {isLast && choices.length > 0 && !busy && (
                      <div className="flex flex-wrap items-center gap-1.5 px-1" data-testid="box-company-choices">
                        <span className="text-xs text-muted-foreground">업체 선택:</span>
                        {choices.map((c) => (
                          <Button
                            key={c}
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => send(`업체는 '${c}'입니다.`, [])}
                            data-testid="button-company-choice"
                          >
                            {c}
                          </Button>
                        ))}
                      </div>
                    )}
                    {isLast && lastInfo && !busy && (
                      <div className="text-[11px] text-muted-foreground px-1" data-testid="text-assistant-answered-by">
                        {modelLabel(lastInfo.model)} · ${lastInfo.costUsd.toFixed(4)}
                      </div>
                    )}
                    {isLast && hint && !busy && lastInfo?.model.includes("haiku") && (
                      <div className="flex items-start gap-2 text-xs bg-blue-50 border border-blue-200 rounded-md px-3 py-2" data-testid="box-precise-hint">
                        <span className="flex-1">
                          <strong>정밀 검토 추천</strong> · {hint}
                        </span>
                        <Button size="sm" variant="outline" className="h-7 text-xs shrink-0" onClick={rerunPrecise} data-testid="button-precise-rerun">
                          Sonnet으로 다시 보기
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })()
            ),
          )}
          {busy && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />ERP 데이터를 조회하는 중...
            </div>
          )}
          {notice && !busy && <div className="text-sm text-amber-700 bg-amber-50 rounded-md px-3 py-2">{notice}</div>}
          {error && <div className="text-sm text-red-600 bg-red-50 rounded-md px-3 py-2">{error}</div>}
          <div ref={bottomRef} />
        </div>

        <form
          className={`border-t p-2 space-y-1.5 ${dragging ? "bg-blue-50 ring-2 ring-blue-300 ring-inset" : ""}`}
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes("Files")) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            addFiles(Array.from(e.dataTransfer.files ?? []));
          }}
        >
          {(attachments.length > 0 || preparing) && (
            <div className="flex flex-wrap gap-1.5" data-testid="list-assistant-attachments">
              {attachments.map((a, k) => (
                <span key={k} className="inline-flex items-center gap-1 text-[11px] border rounded-md pl-1 pr-1.5 py-0.5 bg-muted/40">
                  {a.kind === "image" ? (
                    <img src={`data:${a.mediaType};base64,${a.data}`} alt="" className="h-7 w-7 object-cover rounded" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                  )}
                  <span className="max-w-[160px] truncate">{a.name}</span>
                  <span className="text-muted-foreground">{formatBytes(a.bytes)}</span>
                  <button
                    type="button"
                    className="ml-0.5 text-muted-foreground hover:text-foreground"
                    onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== k))}
                    title="첨부 빼기"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {preparing && (
                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />파일 줄이는 중...
                </span>
              )}
            </div>
          )}
          <div className="flex gap-2">
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPT}
              multiple
              className="hidden"
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="shrink-0"
              onClick={() => fileRef.current?.click()}
              disabled={busy || preparing}
              title={`파일 첨부 — 이미지·PDF·엑셀·CSV, 한 번에 ${LIMITS.perMessage}개 (캡처는 Ctrl+V로 붙여넣기)`}
              data-testid="button-assistant-attach"
            >
              <Paperclip className="h-4 w-4" />
            </Button>
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send(input);
                }
              }}
              placeholder="무엇이든 물어보세요 · 캡처는 Ctrl+V, 파일은 끌어다 놓기 (Enter 전송)"
              className="min-h-[44px] max-h-40 resize-none text-sm"
              disabled={busy}
              data-testid="input-assistant"
            />
            <Button
              type="submit"
              size="icon"
              disabled={busy || preparing || (!input.trim() && !attachments.length)}
              data-testid="button-assistant-send"
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

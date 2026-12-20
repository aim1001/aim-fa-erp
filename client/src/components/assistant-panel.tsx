// AI 비서 대화 패널 (헤더 버튼 → 오른쪽 시트)
// 대화 기록(API 원본 messages)은 클라이언트가 보관하고 매 요청마다 서버에 통째로 보낸다.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Sparkles, Send, RotateCcw, Loader2 } from "lucide-react";
import { queryClient } from "@/lib/queryClient";

type ApiMessage = { role: "user" | "assistant"; content: string | Array<{ type: string; text?: string }> };
type Mode = "fast" | "precise";
type Usage = {
  configured: boolean;
  current: { month: string; calls: number; cost_usd: number };
  previous: { month: string; calls: number; cost_usd: number } | null;
};

const STORAGE_KEY = "assistant-history-v1";
const MODE_KEY = "assistant-mode-v1";

// Haiku 답변 끝의 "[정밀검토 추천] 이유" 줄을 떼어 낸다
const HINT_RE = /\n?\s*\[정밀검토 추천\]\s*(.*)\s*$/;
function splitHint(text: string): { clean: string; hint: string | null } {
  const m = text.match(HINT_RE);
  if (!m) return { clean: text, hint: null };
  return { clean: text.slice(0, m.index).trim(), hint: m[1].trim() || "정확도가 중요한 답변입니다." };
}

function modelLabel(model: string): string {
  if (model.includes("haiku")) return "Haiku(빠름)";
  if (model.includes("sonnet")) return "Sonnet(정밀)";
  return model;
}

const EXAMPLES = [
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

// 화면에 보여줄 말풍선만 추린다(도구 호출·결과 블록은 숨김)
function bubbles(history: ApiMessage[]): Array<{ role: "user" | "assistant"; text: string }> {
  const out: Array<{ role: "user" | "assistant"; text: string }> = [];
  for (const m of history) {
    // 도구를 부르는 중간 응답에 붙은 메모(예: "Group by vendor_id...")는 최종 답이 아니므로 숨긴다
    if (m.role === "assistant" && Array.isArray(m.content) && m.content.some((b) => b.type === "tool_use")) continue;
    const text =
      typeof m.content === "string"
        ? m.content
        : m.content.filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n");
    // 서버가 질문 앞에 붙인 "[오늘: YYYY-MM-DD]"는 화면에서 숨긴다
    const clean = m.role === "user" ? text.replace(/^\[오늘: [^\]]*\]\n?/, "") : text;
    if (clean.trim()) out.push({ role: m.role, text: clean.trim() });
  }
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
  const bottomRef = useRef<HTMLDivElement>(null);

  const { data: usage } = useQuery<Usage>({ queryKey: ["/api/assistant/usage"], enabled: open });

  useEffect(() => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(history));
  }, [history]);

  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history, busy, open]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    await run([...history, { role: "user", content: q }], mode, q);
  }

  // 마지막 질문을 정밀 모드로 다시: 마지막 사용자 질문(문자열 메시지)까지만 남기고 그 뒤(빠른 모드 답·도구 호출)는 버린다
  async function rerunPrecise() {
    if (busy) return;
    let cut = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].role === "user" && typeof history[i].content === "string") {
        cut = i;
        break;
      }
    }
    if (cut < 0) return;
    await run(history.slice(0, cut + 1), "precise", null);
  }

  async function run(next: ApiMessage[], runMode: Mode, typed: string | null) {
    const prev = history;
    setHistory(next);
    setInput("");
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
      if (!res.ok) throw new Error(data.message || `오류 (${res.status})`);
      // 서버가 돌려준 전체 기록(도구 호출 포함)으로 교체.
      // 거절·중단처럼 대화 기록에 없는 안내 문구는 notice로 따로 보여준다.
      const serverHistory: ApiMessage[] = data.messages;
      const shownNow = bubbles(serverHistory);
      const lastShown = shownNow[shownNow.length - 1];
      const reply = String(data.reply || "").trim();
      setHistory(serverHistory);
      setNotice(reply && !(lastShown?.role === "assistant" && lastShown.text === reply) ? reply : null);
      setLastInfo({ model: String(data.model || ""), costUsd: Number(data.costUsd || 0) });
      queryClient.invalidateQueries({ queryKey: ["/api/assistant/usage"] });
    } catch (e: any) {
      setError(e.message || "요청 실패");
      setHistory(prev); // 실패하면 보내기 전 상태로 되돌려서 다시 보낼 수 있게
      if (typed) setInput(typed);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setHistory([]);
    setNotice(null);
    setError(null);
    setLastInfo(null);
  }

  const shown = bubbles(history);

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
            <span className="text-[11px] text-muted-foreground">조회·분석 전용</span>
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
              <p>ERP 데이터를 조회·분석해 드립니다. 지금은 데이터를 바꾸지는 않고, 바꿀 내용은 변경안으로 정리해 드립니다.</p>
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
            b.role === "user" ? (
              <div key={i} className="flex justify-end">
                <div className="bg-primary text-primary-foreground rounded-lg px-3 py-2 text-sm max-w-[85%] whitespace-pre-wrap">{b.text}</div>
              </div>
            ) : (
              (() => {
                const { clean, hint } = splitHint(b.text);
                const isLast = i === shown.length - 1;
                return (
                  <div key={i} className="space-y-1.5">
                    <div className="bg-muted/50 rounded-lg px-3 py-2 max-w-full">
                      <Markdown text={clean} />
                    </div>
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
          className="border-t p-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input);
              }
            }}
            placeholder="무엇이든 물어보세요 (Enter 전송, Shift+Enter 줄바꿈)"
            className="min-h-[44px] max-h-40 resize-none text-sm"
            disabled={busy}
            data-testid="input-assistant"
          />
          <Button type="submit" size="icon" disabled={busy || !input.trim()} data-testid="button-assistant-send">
            <Send className="h-4 w-4" />
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  );
}

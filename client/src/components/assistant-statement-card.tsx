// AI 비서가 만든 거래명세표 초안 카드. 카드는 내용만 보여주고,
// 고치기·저장·메일은 프로젝트 화면과 같은 작성 화면(statement-editor)에서 사용자가 직접 한다.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2, ReceiptText } from "lucide-react";
import { STATEMENT_VAT, type PrintLine, type StatementState } from "@shared/statement";
import { StatementActions, StatementEditorDialog, type SavedStatement } from "./statement-editor";

export type StatementDraft = {
  kind: "statement";
  id: string;
  projects: Array<{ id: string; number: string; description: string | null; total: number; previous: number }>;
  state: StatementState;
  lines: PrintLine[];
  later: string[];
  warnings: string[];
};

// 저장 결과는 대화 기록과 따로 보관(새로고침해도 '저장됨'이 유지되게) — 다른 초안 카드와 같은 저장소
const SAVED_KEY = "assistant-proposals-v1";
function loadSaved(id: string): SavedStatement | null {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) || "{}")[id]?.statement ?? null;
  } catch {
    return null;
  }
}
function storeSaved(id: string, statement: SavedStatement) {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED_KEY) || "{}");
    all[id] = { statement };
    localStorage.setItem(SAVED_KEY, JSON.stringify(all));
  } catch {}
}

const won = (n: number) => Math.round(n || 0).toLocaleString("ko-KR");

export function StatementDraftCard({ draft }: { draft: StatementDraft }) {
  const [saved, setSaved] = useState<SavedStatement | null>(() => loadSaved(draft.id));
  const [open, setOpen] = useState(false);
  useEffect(() => setSaved(loadSaved(draft.id)), [draft.id]);

  const s = draft.state;
  const keep = (x: SavedStatement) => {
    storeSaved(draft.id, x);
    setSaved(x);
  };
  const supply = saved?.supplyAmount ?? s.amount;
  const vat = saved?.vatAmount ?? STATEMENT_VAT(s.amount);

  return (
    <div className="border rounded-lg bg-background text-sm" data-testid={`card-statement-draft-${draft.id}`}>
      <div className="flex items-center gap-2 px-3 py-2 border-b bg-muted/40 rounded-t-lg">
        <ReceiptText className="h-4 w-4" />
        <strong>거래명세표 {saved ? "" : "초안"}</strong>
        {saved ? (
          <span className="ml-auto flex items-center gap-1 text-green-700 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5" />
            저장됨
          </span>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">저장 전</span>
        )}
      </div>
      <div className="p-3 space-y-2 text-xs">
        <div>
          <strong className="text-sm">{draft.projects.map((p) => p.number).join(" + ")}</strong> {saved?.customerName ?? s.customer.name} · 거래일자 {saved?.date ?? s.date}
        </div>
        {!saved && draft.warnings.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5 space-y-0.5">
            {draft.warnings.map((w, i) => (
              <div key={i} className="flex gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                {w}
              </div>
            ))}
          </div>
        )}
        {saved ? (
          <div>{saved.summary}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="bg-muted text-left">
                  <th className="border px-1 py-1">품목</th>
                  <th className="border px-1 py-1">규격</th>
                  <th className="border px-1 py-1 text-right">수량</th>
                  <th className="border px-1 py-1 text-right">금액</th>
                </tr>
              </thead>
              <tbody>
                {draft.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="border px-1 py-1">{l.name}</td>
                    <td className="border px-1 py-1 text-muted-foreground">{l.spec}</td>
                    <td className="border px-1 py-1 text-right">{l.quantity ?? ""}</td>
                    <td className="border px-1 py-1 text-right whitespace-nowrap">{l.amount == null ? "-" : won(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!saved && draft.later.length > 0 && <div className="text-muted-foreground">나중에 납품: {draft.later.join(", ")}</div>}
        <div className="flex justify-end gap-3">
          <span>공급가 {won(supply)}원</span>
          <span>VAT {won(vat)}원</span>
          <strong>합계 {won(supply + vat)}원</strong>
        </div>
        {saved ? (
          <StatementActions statement={saved} onChanged={keep} />
        ) : (
          <Button size="sm" className="h-7 text-xs" onClick={() => setOpen(true)} data-testid="button-statement-draft-open">
            열어서 확인·저장
          </Button>
        )}
      </div>
      {open && (
        <StatementEditorDialog projectIds={s.projectIds} initial={s} clientKey={draft.id} onClose={() => setOpen(false)} onSaved={keep} />
      )}
    </div>
  );
}

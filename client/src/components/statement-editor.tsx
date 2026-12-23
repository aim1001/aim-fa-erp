// 거래명세표: 작성 화면 + 프로젝트의 명세표 목록 + 저장 뒤 PDF·메일 버튼.
// 저장은 [저장 확인], 메일은 [보내기]를 눌러야만 실행된다. 금액 계산은 서버와 같은 shared/statement.ts를 쓴다.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, Loader2, Mail, Plus, Trash2, UploadCloud } from "lucide-react";
import {
  computeStatement, initialState, leftOf, refreshState, remainingOf, stageSpecOf, statementProblems, STATEMENT_VAT, suggestAmount, typedRow,
  type RowDisplay, type StatementRow, type StatementSource, type StatementState,
} from "@shared/statement";

export type SavedStatement = {
  id: string;
  projects: Array<{ id: string; number: string; amount: number }>;
  customerId: string | null;
  customerName: string;
  date: string;
  mode: "items" | "stage";
  supplyAmount: number;
  vatAmount: number;
  summary: string;
  lineCount: number;
  fileName: string | null;
  onedriveWebUrl: string | null;
  onedriveError: string | null;
  emailedTo: string | null;
  emailedAt: string | null;
};

const won = (n: number) => Math.round(n || 0).toLocaleString("ko-KR");
const todayKst = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

// apiRequest 오류는 '409: {"message":"…"}' 모양이다
function errorOf(e: any): { message: string; code?: string } {
  const text = String(e?.message ?? e);
  try {
    const d = JSON.parse(text.slice(text.indexOf("{")));
    return { message: d.message || text, code: d.code };
  } catch {
    return { message: text };
  }
}

const refreshLists = () => {
  queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[0] === "/api/projects" && q.queryKey[2] === "statements",
  });
  queryClient.invalidateQueries({ queryKey: ["/api/statements/source"] });
};

function MoneyInput({ value, onChange, className, ...rest }: { value: number; onChange: (n: number) => void; className?: string; [k: string]: any }) {
  return (
    <Input
      inputMode="numeric"
      className={`text-right tabular-nums ${className ?? ""}`}
      value={value ? won(value) : ""}
      placeholder="0"
      onChange={(e) => onChange(Math.min(2_000_000_000, Number(e.target.value.replace(/[^\d]/g, "")) || 0))}
      {...rest}
    />
  );
}

// ───────────────────────── 저장된 명세표의 버튼(PDF·원드라이브·메일) ─────────────────────────

export function StatementActions({ statement, onChanged }: { statement: SavedStatement; onChanged?: (s: SavedStatement) => void }) {
  const [open, setOpen] = useState(false);
  const [mail, setMail] = useState({ to: "", cc: "", subject: "", body: "" });
  const [busy, setBusy] = useState<"mail" | "drive" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data: settings } = useQuery<any>({ queryKey: ["/api/company-settings"] });
  const ids = statement.projects.map((p) => p.id).join(",");
  const { data: source } = useQuery<StatementSource>({
    queryKey: ["/api/statements/source", ids],
    queryFn: async () => (await apiRequest("GET", `/api/statements/source?projects=${encodeURIComponent(ids)}`)).json(),
    enabled: open,
  });
  const contacts = source?.contacts ?? [];

  const done = (s: SavedStatement) => {
    onChanged?.(s);
    refreshLists();
  };

  function openMail() {
    const label = String(settings?.companyName || "에이아이엠").replace(/^주식회사\s*/, "").replace(/\s*주식회사$/, "");
    const nums = statement.projects.map((p) => p.number).filter(Boolean).join("+");
    setMail({
      to: "",
      cc: settings?.autoCc || "",
      subject: `[${label}-거래명세표] ${[nums, statement.customerName].filter(Boolean).join(" ")} ${statement.date}`,
      body: [
        "안녕하세요.",
        `${settings?.companyName || "에이아이엠"}입니다.`,
        "",
        "거래명세표를 첨부드리오니 확인 부탁드립니다.",
        `거래일자: ${statement.date}`,
        `합계: ${won(statement.supplyAmount + statement.vatAmount)}원 (VAT 포함)`,
        "",
        "감사합니다.",
        ...(settings?.phone ? [`Tel: ${settings.phone}`] : []),
      ].join("\n"),
    });
    setError(null);
    setOpen(true);
  }

  async function run(kind: "mail" | "drive") {
    setBusy(kind);
    setError(null);
    try {
      const res =
        kind === "mail"
          ? await apiRequest("POST", `/api/statements/${statement.id}/send-email`, mail)
          : await apiRequest("POST", `/api/statements/${statement.id}/onedrive`);
      done(await res.json());
      if (kind === "mail") setOpen(false);
    } catch (e) {
      setError(errorOf(e).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
          <a href={`/api/statements/${statement.id}/pdf`} target="_blank" rel="noreferrer" data-testid={`link-statement-pdf-${statement.id}`}>
            <FileText className="h-3 w-3 mr-1" />
            PDF 보기
          </a>
        </Button>
        {statement.onedriveWebUrl ? (
          <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
            <a href={statement.onedriveWebUrl} target="_blank" rel="noreferrer">
              <ExternalLink className="h-3 w-3 mr-1" />
              원드라이브
            </a>
          </Button>
        ) : (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => run("drive")} disabled={!!busy}>
            {busy === "drive" ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <UploadCloud className="h-3 w-3 mr-1" />}
            원드라이브에 저장
          </Button>
        )}
        {!open && (
          <Button size="sm" className="h-7 text-xs" onClick={openMail} data-testid={`button-statement-mail-${statement.id}`}>
            <Mail className="h-3 w-3 mr-1" />
            {statement.emailedTo ? "메일 다시 보내기" : "메일 보내기"}
          </Button>
        )}
        {statement.emailedTo && <span className="text-green-700">메일 발송 {statement.emailedTo}</span>}
      </div>
      {!statement.onedriveWebUrl && statement.onedriveError && (
        <div className="text-amber-700">원드라이브에 저장하지 못했습니다: {statement.onedriveError}</div>
      )}
      {open && (
        <div className="border rounded-md p-2 space-y-1.5" data-testid="form-statement-mail">
          <div className="grid grid-cols-[50px_1fr] gap-x-2 gap-y-1 items-center">
            <span className="text-muted-foreground">받는 분</span>
            <Input className="h-7 text-xs" value={mail.to} placeholder="이메일 주소" onChange={(e) => setMail((m) => ({ ...m, to: e.target.value }))} data-testid="input-statement-mail-to" />
            {contacts.length > 0 && (
              <>
                <span />
                <div className="flex flex-wrap gap-1">
                  {contacts.map((c) => (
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
            <Input className="h-7 text-xs" value={mail.cc} onChange={(e) => setMail((m) => ({ ...m, cc: e.target.value }))} />
            <span className="text-muted-foreground">제목</span>
            <Input className="h-7 text-xs" value={mail.subject} onChange={(e) => setMail((m) => ({ ...m, subject: e.target.value }))} />
          </div>
          <Textarea className="text-xs min-h-[130px]" value={mail.body} onChange={(e) => setMail((m) => ({ ...m, body: e.target.value }))} />
          <div className="text-[11px] text-muted-foreground">첨부: {statement.fileName}</div>
          <div className="flex gap-2">
            <Button size="sm" className="h-7 text-xs" onClick={() => run("mail")} disabled={!!busy || !EMAIL.test(mail.to.trim())} data-testid="button-statement-mail-send">
              {busy === "mail" ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Mail className="h-3 w-3 mr-1" />}
              보내기
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen(false)} disabled={!!busy}>
              취소
            </Button>
          </div>
        </div>
      )}
      {error && <div className="text-red-600 bg-red-50 rounded px-2 py-1">{error}</div>}
    </div>
  );
}

// ───────────────────────── 프로젝트 상세의 '거래명세표' 탭 ─────────────────────────

export function StatementsTab({ projectId }: { projectId: string }) {
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data: list, isLoading } = useQuery<SavedStatement[]>({ queryKey: ["/api/projects", projectId, "statements"] });

  async function remove(id: string) {
    setError(null);
    try {
      await apiRequest("DELETE", `/api/statements/${id}`);
      setDeleting(null);
      refreshLists();
    } catch (e) {
      setError(errorOf(e).message);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center">
        <span className="text-xs text-muted-foreground">
          {list?.length ? `${list.length}장 · 공급가 합계 ${won(list.reduce((t, s) => t + (s.projects.find((p) => p.id === projectId)?.amount ?? 0), 0))}원` : ""}
        </span>
        <Button size="sm" className="ml-auto h-7 text-xs" onClick={() => setCreating(true)} data-testid="button-new-statement">
          <Plus className="h-3 w-3 mr-1" />
          거래명세표 만들기
        </Button>
      </div>
      {isLoading && <div className="text-xs text-muted-foreground">불러오는 중…</div>}
      {list?.length === 0 && (
        <div className="text-xs text-muted-foreground border rounded-md p-3">
          ERP에서 만든 명세표가 없습니다. 예전에 엑셀로 만든 명세표는 여기에 나오지 않고 남은 수량에도 반영되지 않습니다.
        </div>
      )}
      {list?.map((s) => (
        <div key={s.id} className="border rounded-md p-2 space-y-2" data-testid={`row-statement-${s.id}`}>
          <div className="flex items-start gap-2 text-sm">
            <span className="whitespace-nowrap tabular-nums">{s.date}</span>
            <span className="flex-1 min-w-0 break-words">
              {s.summary}
              {s.projects.length > 1 && <span className="text-xs text-muted-foreground"> ({s.projects.map((p) => p.number).join("+")} 합침)</span>}
            </span>
            <span className="whitespace-nowrap tabular-nums font-medium">{won(s.supplyAmount)}원</span>
            <button type="button" className="p-0.5 text-muted-foreground hover:text-red-600" title="명세표 삭제" onClick={() => setDeleting(s.id)}>
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          {deleting === s.id && (
            <div className="border border-red-200 bg-red-50 rounded-md p-2 text-xs space-y-1.5">
              <div>이 명세표 기록을 지우면 납품한 수량이 다시 남은 수량으로 돌아갑니다. 되돌릴 수 없습니다. 원드라이브의 PDF는 그대로 남습니다.</div>
              <div className="flex gap-2">
                <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => remove(s.id)}>
                  삭제 확인
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDeleting(null)}>
                  취소
                </Button>
              </div>
            </div>
          )}
          <StatementActions statement={s} />
        </div>
      ))}
      {error && <div className="text-xs text-red-600">{error}</div>}
      {creating && <StatementEditorDialog projectIds={[projectId]} onClose={() => setCreating(false)} />}
    </div>
  );
}

// ───────────────────────── 작성 화면 ─────────────────────────

export function StatementEditorDialog({
  projectIds,
  initial,
  clientKey,
  onClose,
  onSaved,
}: {
  projectIds: string[];
  /** AI 비서 초안으로 열 때의 값 */
  initial?: StatementState;
  clientKey?: string;
  onClose: () => void;
  onSaved?: (s: SavedStatement) => void;
}) {
  const [ids, setIds] = useState(projectIds);
  const [src, setSrc] = useState<StatementSource | null>(null);
  const [state, setState] = useState<StatementState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedStatement | null>(null);
  const key = useRef(clientKey || `ed-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const usedInitial = useRef(false);

  // 남은 수량이 중요하므로 열 때마다 새로 읽는다
  useEffect(() => {
    let alive = true;
    setSrc(null);
    setLoadError(null);
    apiRequest("GET", `/api/statements/source?projects=${encodeURIComponent(ids.join(","))}`)
      .then((r) => r.json())
      .then((s: StatementSource) => {
        if (!alive) return;
        const useDraft = initial && !usedInitial.current;
        usedInitial.current = true;
        setSrc(s);
        setState((prev) => {
          if (useDraft) return refreshState(initial, s);
          const next = initialState(s, prev?.date ?? todayKst());
          return prev ? { ...next, workName: prev.workName, workNo: prev.workNo, customer: prev.customer } : next;
        });
      })
      .catch((e) => alive && setLoadError(errorOf(e).message));
    return () => {
      alive = false;
    };
  }, [ids]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="block w-[96vw] max-w-[1440px] max-h-[94vh] overflow-y-auto p-4"
        onInteractOutside={(e) => e.preventDefault()}
        data-testid="dialog-statement-editor"
      >
        <DialogHeader className="mb-3">
          <DialogTitle>거래명세표 {saved ? "저장됨" : "만들기"}</DialogTitle>
          <DialogDescription>
            {src ? `${src.projects.map((p) => p.number).join(" + ")} ${src.customer.name} · 계약금액 ${won(src.projects.reduce((t, p) => t + p.total, 0))}원` : "프로젝트에서 품목을 불러옵니다."}
          </DialogDescription>
        </DialogHeader>
        {loadError && <div className="text-sm text-red-600 bg-red-50 rounded p-2">{loadError}</div>}
        {!src && !loadError && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground p-6">
            <Loader2 className="h-4 w-4 animate-spin" />
            품목과 남은 수량을 불러오는 중…
          </div>
        )}
        {saved ? (
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-1.5 text-green-700">
              <CheckCircle2 className="h-4 w-4" />
              {saved.date} · 합계 {won(saved.supplyAmount + saved.vatAmount)}원으로 저장했습니다.
            </div>
            <StatementActions
              statement={saved}
              onChanged={(s) => {
                setSaved(s);
                onSaved?.(s);
              }}
            />
          </div>
        ) : (
          src &&
          state && (
            <Editor
              src={src}
              state={state}
              setState={setState as any}
              setIds={setIds}
              clientKey={key.current}
              onSaved={(s) => {
                setSaved(s);
                onSaved?.(s);
                refreshLists();
              }}
            />
          )
        )}
      </DialogContent>
    </Dialog>
  );
}

function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1180px)").matches);
  useEffect(() => {
    const m = window.matchMedia("(min-width: 1180px)");
    const f = () => setWide(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return wide;
}

function Editor({
  src,
  state: s,
  setState,
  setIds,
  clientKey,
  onSaved,
}: {
  src: StatementSource;
  state: StatementState;
  setState: (fn: (s: StatementState) => StatementState) => void;
  setIds: (ids: string[]) => void;
  clientKey: string;
  onSaved: (s: SavedStatement) => void;
}) {
  const wide = useWide();
  const [showPreview, setShowPreview] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [showDone, setShowDone] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const left = leftOf(src);
  const total = src.projects.reduce((t, p) => t + p.total, 0);
  const multi = src.projects.length > 1;
  const calc = useMemo(() => computeStatement(s), [s]);
  const problems = useMemo(() => statementProblems(s), [s]);
  const over = total > 0 ? s.amount - left : 0;

  // 내용이 바뀌면 확인 상자를 닫는다(확인한 내용과 저장되는 내용이 달라지지 않게)
  const edit = (patch: Partial<StatementState>) => {
    setConfirming(false);
    setState((p) => ({ ...p, ...patch }));
  };
  // 품목 구성을 바꾸면 금액도 따라간다(직접 고친 뒤에는 그대로)
  const editRows = (fn: (rows: StatementRow[]) => StatementRow[], more?: Partial<StatementState>) => {
    setConfirming(false);
    setState((p) => {
      const n = { ...p, ...more, rows: fn(p.rows) };
      return n.amountAuto && n.mode === "items" ? { ...n, amount: suggestAmount(n, left) } : n;
    });
  };
  const setRow = (key: string, patch: Partial<StatementRow>) => editRows((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const isDone = (r: StatementRow) => r.sourceItemId !== null && remainingOf(r) === 0;
  const doneRows = s.rows.filter(isDone);
  const openRows = s.rows.filter((r) => !isDone(r));
  const later = openRows.filter((r) => r.sourceItemId !== null && remainingOf(r) > r.qty).length;

  function setDisplay(r: StatementRow, v: RowDisplay | "later") {
    if (v === "later") return setRow(r.key, { qty: 0, display: "show" });
    setRow(r.key, { display: v, qty: r.qty || (r.sourceItemId ? remainingOf(r) : 1) });
  }
  function bundle() {
    const picked = s.rows.filter((r) => selected.includes(r.key) && r.qty > 0);
    if (picked.length < 2) return;
    const key = `b${Date.now()}`;
    const b = { key, name: `${picked[0].name} 외`, spec: "", qty: Math.min(...picked.map((r) => r.qty)), net: s.bundles.length === 0 };
    editRows((rows) => rows.map((r) => (picked.includes(r) ? { ...r, bundle: key, display: "show" } : r)), { bundles: [...s.bundles, b] });
    setSelected([]);
  }
  const unbundle = (key: string) =>
    editRows((rows) => rows.map((r) => (r.bundle === key ? { ...r, bundle: null } : r)), { bundles: s.bundles.filter((b) => b.key !== key) });
  const setBundle = (key: string, patch: Partial<StatementState["bundles"][number]>) =>
    edit({ bundles: s.bundles.map((b) => (b.key === key ? { ...b, ...patch } : b)) });

  function pickStage(k: StatementSource["stages"][number]) {
    edit({ mode: "stage", stage: k.key, stageSpec: stageSpecOf(k), amount: k.supply, amountAuto: false });
  }
  function setMode(mode: "items" | "stage") {
    if (mode === s.mode) return;
    if (mode === "stage") return src.stages[0] && pickStage(src.stages[src.stages.length - 1]);
    setConfirming(false);
    setState((p) => {
      const n = { ...p, mode, stage: null, amountAuto: true };
      return { ...n, amount: suggestAmount(n, left) };
    });
  }

  // 금액이 적힌 줄이 하나뿐이면(나머지는 숨김) 그 줄에 이번 금액 전부를 적을 수 있다
  const priced = s.mode === "items" ? s.rows.filter((r) => r.qty > 0 && r.display === "show" && !r.bundle && !isDone(r)) : [];
  const activeBundles = s.bundles.filter((b) => s.rows.some((r) => r.bundle === b.key && r.qty > 0 && r.display !== "omit"));
  const single = priced.length === 1 && activeBundles.length === 0 && s.amount % priced[0].qty === 0 ? priced[0] : null;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await apiRequest("POST", "/api/statements", { state: s, clientKey, allowOver: over > 0 });
      onSaved(await res.json());
    } catch (e) {
      setError(errorOf(e).message);
      setConfirming(false);
    } finally {
      setSaving(false);
    }
  }

  const rowView = (r: StatementRow, child = false) => {
    const typed = r.sourceItemId === null;
    const mode = r.qty === 0 ? "later" : r.display;
    const off = mode === "later" || mode === "omit";
    return (
      <tr key={r.key} className={`border-b ${child ? "bg-blue-50/50" : ""} ${off ? "text-muted-foreground" : ""}`} data-testid={`row-item-${r.key}`}>
        <td className="px-1 text-center">
          {!child && (
            <input
              type="checkbox"
              aria-label={`${r.name} 선택`}
              checked={selected.includes(r.key)}
              onChange={(e) => setSelected((x) => (e.target.checked ? [...x, r.key] : x.filter((k) => k !== r.key)))}
            />
          )}
        </td>
        <td className={`py-1 pr-1 ${child ? "pl-4" : ""}`}>
          <Input className="h-6 text-xs px-1.5" value={r.name} aria-label="품목" placeholder="품목" onChange={(e) => setRow(r.key, { name: e.target.value })} />
          <Input className="h-6 text-[11px] px-1.5 mt-0.5 text-muted-foreground" value={r.spec} aria-label="규격" placeholder="규격" onChange={(e) => setRow(r.key, { spec: e.target.value })} />
          {multi && r.projectId && <span className="text-[10px] text-muted-foreground px-1">{src.projects.find((p) => p.id === r.projectId)?.number}</span>}
        </td>
        <td className="px-1 text-right tabular-nums">{typed ? "-" : remainingOf(r)}</td>
        <td className="px-1">
          <Input
            type="number"
            min={0}
            max={typed ? undefined : remainingOf(r)}
            className="h-7 w-16 text-xs text-right px-1.5"
            aria-label={`${r.name} 이번 수량`}
            value={r.qty}
            onChange={(e) => {
              const n = Math.max(0, parseInt(e.target.value) || 0);
              setRow(r.key, { qty: typed ? Math.min(n, 1_000_000) : Math.min(n, remainingOf(r)) });
            }}
          />
        </td>
        <td className="px-1">
          <MoneyInput className="h-7 w-28 text-xs px-1.5" aria-label={`${r.name} 단가`} value={r.unitPrice} onChange={(n) => setRow(r.key, { unitPrice: n })} />
        </td>
        <td className="px-1 text-right tabular-nums whitespace-nowrap">{mode === "show" ? won(r.qty * r.unitPrice) : "-"}</td>
        <td className="px-1">
          <div className="flex items-center gap-1">
            <select
              className="h-7 border rounded-md px-1 text-xs bg-background text-foreground"
              aria-label={`${r.name} 표시 방법`}
              value={mode}
              onChange={(e) => setDisplay(r, e.target.value as any)}
            >
              <option value="show">적기</option>
              {!child && <option value="hide">금액 숨김</option>}
              <option value="omit">빼기</option>
              <option value="later">나중에</option>
            </select>
            {typed && (
              <button type="button" className="p-0.5 hover:text-red-600" title="줄 삭제" onClick={() => editRows((rows) => rows.filter((x) => x.key !== r.key))}>
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  };

  const seen = new Set<string>();
  const label = "text-xs text-muted-foreground space-y-0.5 block";

  return (
    <div className={wide ? "grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-4 items-start" : "space-y-3"}>
      <div className="space-y-3 min-w-0">
        <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
          <label className={label}>
            거래일자
            <Input type="date" className="h-8 text-sm text-foreground" value={s.date} onChange={(e) => edit({ date: e.target.value })} data-testid="input-statement-date" />
          </label>
          <label className={label}>
            공사명
            <Input className="h-8 text-sm text-foreground" value={s.workName} placeholder="비우면 적지 않음" onChange={(e) => edit({ workName: e.target.value })} />
          </label>
          <label className={label}>
            공사 No.
            <Input className="h-8 text-sm text-foreground" value={s.workNo} placeholder="비우면 적지 않음" onChange={(e) => edit({ workNo: e.target.value })} />
          </label>
          <label className={label}>
            공급받는자
            <Input className="h-8 text-sm text-foreground" value={s.customer.name} onChange={(e) => edit({ customer: { ...s.customer, name: e.target.value } })} />
          </label>
          <label className={label}>
            주소
            <Input className="h-8 text-sm text-foreground" value={s.customer.address} onChange={(e) => edit({ customer: { ...s.customer, address: e.target.value } })} />
          </label>
          <label className={label}>
            전화
            <Input className="h-8 text-sm text-foreground" value={s.customer.phone} onChange={(e) => edit({ customer: { ...s.customer, phone: e.target.value } })} />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex border rounded-md overflow-hidden text-xs" role="group" aria-label="적는 방식">
            {(["items", "stage"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={s.mode === m}
                disabled={m === "stage" && src.stages.length === 0}
                className={`px-3 py-1.5 disabled:opacity-40 ${s.mode === m ? "bg-foreground text-background" : "hover:bg-accent"}`}
                onClick={() => setMode(m)}
              >
                {m === "items" ? "품목으로" : "단계 금액으로"}
              </button>
            ))}
          </div>
          {src.mergeable.length > 0 && src.projects.length < 5 && (
            <select
              className="h-8 border rounded-md px-1 text-xs bg-background max-w-[260px]"
              value=""
              aria-label="다른 프로젝트 합치기"
              onChange={(e) => e.target.value && setIds([...s.projectIds, e.target.value])}
            >
              <option value="">다른 프로젝트 합치기…</option>
              {src.mergeable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.number} {p.description ?? ""} ({won(p.total)}원)
                </option>
              ))}
            </select>
          )}
          {multi && (
            <button type="button" className="text-xs underline text-muted-foreground" onClick={() => setIds([s.projectIds[0]])}>
              합치기 취소
            </button>
          )}
        </div>

        {s.mode === "stage" ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {src.stages.map((k) => (
                <Button key={k.key} size="sm" variant={s.stage === k.key ? "default" : "outline"} className="h-8 text-xs" onClick={() => pickStage(k)}>
                  {stageSpecOf(k)} · {won(k.supply)}원
                </Button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className={label}>
                품목에 적을 이름
                <Input className="h-8 text-sm text-foreground" value={s.stageName} onChange={(e) => edit({ stageName: e.target.value })} />
              </label>
              <label className={label}>
                규격에 적을 말
                <Input className="h-8 text-sm text-foreground" value={s.stageSpec} onChange={(e) => edit({ stageSpec: e.target.value })} />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">단계 금액으로 적으면 납품 수량은 기록되지 않습니다.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {src.itemsFrom !== "project" && (
              <div className="text-xs bg-amber-50 text-amber-800 rounded-md px-2 py-1.5">
                {src.itemsFrom === "quotation" && "프로젝트에 품목이 없어 연결된 견적서의 품목을 가져왔습니다."}
                {src.itemsFrom === "none" && "프로젝트와 견적서에 품목이 없습니다. 품목을 직접 적어 주세요."}
                {src.itemsFrom === "mixed" && "품목이 없는 프로젝트가 있습니다. 견적서에서 가져온 품목을 확인하거나 직접 적어 주세요."}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" className="h-7 text-xs" disabled={selected.length < 2} onClick={bundle} data-testid="button-statement-bundle">
                선택한 {selected.length || ""} 품목 한 줄로 묶기
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                disabled={!selected.length}
                onClick={() => {
                  editRows((rows) => rows.map((r) => (selected.includes(r.key) ? { ...r, qty: 0, display: "show" } : r)));
                  setSelected([]);
                }}
              >
                선택 품목 나중에
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => editRows((rows) => rows.map((r) => (r.sourceItemId ? { ...r, qty: remainingOf(r) } : r)), { amountAuto: true })}
              >
                남은 것 모두 이번에
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => editRows((rows) => [...rows, typedRow({ key: `new-${Date.now()}`, projectId: multi ? null : s.projectIds[0] })])}
                data-testid="button-statement-add-row"
              >
                <Plus className="h-3 w-3 mr-1" />
                직접 입력
              </Button>
            </div>
            <div className="overflow-x-auto border rounded-md">
              <table className="w-full text-xs min-w-[620px]">
                <thead>
                  <tr className="bg-muted text-muted-foreground">
                    <th className="w-7" />
                    <th className="text-left py-1.5 font-medium">품목 · 규격</th>
                    <th className="text-right px-1 font-medium">남음</th>
                    <th className="text-left px-1 font-medium">이번</th>
                    <th className="text-right px-1 font-medium">단가</th>
                    <th className="text-right px-1 font-medium">금액</th>
                    <th className="text-left px-1 font-medium" title="빼기: 명세표에 적지 않지만 납품한 것으로 기록합니다. 나중에: 이번에 납품하지 않습니다.">
                      명세표에
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {doneRows.length > 0 && (
                    <tr className="border-b text-muted-foreground bg-muted/40">
                      <td />
                      <td colSpan={5} className="py-1.5">
                        이미 납품한 품목 {doneRows.length}줄
                      </td>
                      <td className="px-1">
                        <button type="button" className="underline" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
                          {showDone ? "접기" : "보기"}
                        </button>
                      </td>
                    </tr>
                  )}
                  {showDone &&
                    doneRows.map((r) => (
                      <tr key={r.key} className="border-b text-muted-foreground bg-muted/40">
                        <td />
                        <td className="py-1 px-1.5" colSpan={5}>
                          {r.name} <span className="text-[11px]">{r.spec}</span>
                        </td>
                        <td className="px-1 whitespace-nowrap">{r.ordered}개 납품</td>
                      </tr>
                    ))}
                  {openRows.map((r) => {
                    const b = r.bundle ? s.bundles.find((x) => x.key === r.bundle) : undefined;
                    if (!b) return rowView(r);
                    if (seen.has(b.key)) return null;
                    seen.add(b.key);
                    return [
                      <tr key={b.key} className="border-b bg-blue-100/60">
                        <td />
                        <td className="py-1 pr-1">
                          <Input className="h-6 text-xs px-1.5 font-medium" value={b.name} aria-label="묶음 이름" onChange={(e) => setBundle(b.key, { name: e.target.value })} />
                          <Input className="h-6 text-[11px] px-1.5 mt-0.5" value={b.spec} aria-label="묶음 규격" placeholder="규격" onChange={(e) => setBundle(b.key, { spec: e.target.value })} />
                        </td>
                        <td />
                        <td className="px-1">
                          <Input
                            type="number"
                            min={1}
                            className="h-7 w-16 text-xs text-right px-1.5"
                            aria-label="묶음 수량"
                            value={b.qty}
                            onChange={(e) => setBundle(b.key, { qty: Math.min(1_000_000, Math.max(1, parseInt(e.target.value) || 1)) })}
                          />
                        </td>
                        <td colSpan={2} className="px-1">
                          <label className="flex items-center gap-1">
                            <input type="checkbox" checked={b.net} disabled={activeBundles.length > 1} onChange={(e) => setBundle(b.key, { net: e.target.checked })} />
                            네고 포함해서 적기
                          </label>
                        </td>
                        <td className="px-1">
                          <button type="button" className="underline" onClick={() => unbundle(b.key)}>
                            풀기
                          </button>
                        </td>
                      </tr>,
                      ...openRows.filter((x) => x.bundle === b.key).map((x) => rowView(x, true)),
                    ];
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 items-center max-w-[420px] ml-auto text-sm">
          {s.mode === "items" && (
            <>
              <span className="text-muted-foreground">적은 품목 합</span>
              <span className="text-right tabular-nums">{won(calc.listed)}</span>
              <span className="text-muted-foreground">NEGO (자동)</span>
              <span className="text-right tabular-nums">{calc.nego ? won(calc.nego) : "없음"}</span>
            </>
          )}
          <label htmlFor="statement-amount" className="font-medium">
            이번 명세표 금액 <span className="text-xs text-muted-foreground font-normal">(VAT 별도)</span>
          </label>
          <MoneyInput id="statement-amount" className="h-8 w-40" value={s.amount} onChange={(n) => edit({ amount: n, amountAuto: false })} data-testid="input-statement-amount" />
          <span className="text-muted-foreground">VAT</span>
          <span className="text-right tabular-nums">{won(STATEMENT_VAT(s.amount))}</span>
          <strong className="border-t pt-1.5">합계</strong>
          <strong className="border-t pt-1.5 text-right tabular-nums" data-testid="text-statement-total">
            {won(s.amount + STATEMENT_VAT(s.amount))}
          </strong>
        </div>

        {calc.gap > 0 && (
          <div className="text-xs bg-amber-50 text-amber-800 rounded-md px-2 py-2 space-y-1.5">
            <div>적은 품목의 합이 이번 금액보다 {won(calc.gap)}원 적습니다. 금액을 맞춰야 저장할 수 있습니다.</div>
            <div className="flex flex-wrap gap-1.5">
              {calc.listed > 0 && (
                <Button size="sm" variant="outline" className="h-7 text-xs text-foreground" onClick={() => edit({ amount: calc.listed, amountAuto: false })}>
                  이번 금액을 {won(calc.listed)}원으로
                </Button>
              )}
              {single && (
                <Button size="sm" variant="outline" className="h-7 text-xs text-foreground" onClick={() => setRow(single.key, { unitPrice: s.amount / single.qty })}>
                  ‘{single.name}’에 이번 금액 전부 적기
                </Button>
              )}
              {activeBundles.length === 1 && !activeBundles[0].net && (
                <Button size="sm" variant="outline" className="h-7 text-xs text-foreground" onClick={() => setBundle(activeBundles[0].key, { net: true })}>
                  묶음 금액을 이번 금액에 맞추기
                </Button>
              )}
            </div>
          </div>
        )}

        {(src.previous.length > 0 || later > 0 || over !== 0) && total > 0 && (
          <div>
            <div className="text-sm font-medium mb-1">납품 진행</div>
            <table className="w-full text-xs">
              <tbody>
                {src.previous.map((p) => (
                  <tr key={p.id} className="border-b">
                    <td className="py-1 w-24 tabular-nums">{p.date}</td>
                    <td>{p.summary}</td>
                    <td className="text-right tabular-nums">{won(p.amount)}</td>
                  </tr>
                ))}
                <tr className="border-b font-medium">
                  <td className="py-1 w-24 tabular-nums">{s.date}</td>
                  <td>이번</td>
                  <td className="text-right tabular-nums">{won(s.amount)}</td>
                </tr>
                <tr className="border-b text-muted-foreground">
                  <td className="py-1">나중에</td>
                  <td>{s.mode === "stage" ? "남은 계약금액" : later ? `품목 ${later}줄 남음` : "남은 품목 없음"}</td>
                  <td className="text-right tabular-nums">{won(Math.max(0, left - s.amount))}</td>
                </tr>
                <tr className="text-muted-foreground">
                  <td className="py-1">계약금액</td>
                  <td />
                  <td className="text-right tabular-nums">{won(total)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {over > 0 && (
          <div className="flex gap-1.5 text-xs bg-red-50 text-red-700 rounded-md px-2 py-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            지금까지 만든 명세표와 합치면 계약금액보다 {won(over)}원 많습니다. 맞는 금액인지 확인하세요.
          </div>
        )}

        {error && <div className="text-xs text-red-600 bg-red-50 rounded px-2 py-1.5">{error}</div>}

        {confirming ? (
          <div className="border border-primary/40 bg-primary/5 rounded-md p-3 text-sm space-y-2" data-testid="box-statement-confirm">
            <div className="font-medium">
              {s.customer.name} · {s.date} · 합계 {won(s.amount + STATEMENT_VAT(s.amount))}원
            </div>
            <ul className="list-disc pl-4 text-xs space-y-0.5">
              <li>{s.mode === "items" ? "이번에 납품한 품목과 수량이 기록됩니다." : "단계 금액만 기록되고 납품 수량은 바뀌지 않습니다."}</li>
              <li>
                {src.projects[0].hasFolder ? `PDF가 원드라이브 ${src.projects[0].number} 폴더의 '거래명세표'에 저장됩니다.` : "이 프로젝트는 원드라이브 폴더가 연결되어 있지 않아 PDF는 ERP에서만 볼 수 있습니다."}
              </li>
              <li>계산서와 수금은 바뀌지 않습니다. 메일은 아직 보내지 않습니다.</li>
              {over > 0 && <li className="text-red-700">계약금액보다 {won(over)}원 많은 채로 저장합니다.</li>}
            </ul>
            <div className="flex gap-2">
              <Button size="sm" onClick={save} disabled={saving} data-testid="button-statement-confirm">
                {saving && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
                저장 확인
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={saving}>
                취소
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={problems.length > 0} onClick={() => setConfirming(true)} data-testid="button-statement-save">
              명세표 저장
            </Button>
            {!wide && (
              <Button size="sm" variant="outline" onClick={() => setShowPreview((v) => !v)}>
                {showPreview ? "미리보기 닫기" : "미리보기"}
              </Button>
            )}
            <span className="text-xs text-muted-foreground">{problems.length ? <span className="text-red-600">{problems.join(" ")}</span> : "메일은 저장한 뒤에 확인하고 보냅니다."}</span>
          </div>
        )}
      </div>
      {(wide || showPreview) && <Preview state={s} problem={problems[0] ?? null} />}
    </div>
  );
}

// 실제로 저장·발송될 PDF를 그대로 보여준다. 고치는 동안 매번 만들지 않게 잠깐 기다렸다가 만든다.
function Preview({ state, problem }: { state: StatementState; problem: string | null }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const body = JSON.stringify({ state });

  useEffect(() => {
    if (problem) {
      setBusy(false);
      return;
    }
    const ctl = new AbortController();
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/statements/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          credentials: "include",
          signal: ctl.signal,
        });
        if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
        const blob = await res.blob();
        if (ctl.signal.aborted) return;
        setUrl(URL.createObjectURL(blob));
        setError(null);
      } catch (e: any) {
        if (e?.name !== "AbortError") setError(errorOf(e).message);
      } finally {
        if (!ctl.signal.aborted) setBusy(false);
      }
    }, 700);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [body, problem]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  return (
    <div className="border rounded-md overflow-hidden sticky top-0 min-w-0">
      <div className="flex items-center gap-2 px-3 py-2 text-xs border-b bg-muted/40">
        <strong>인쇄될 모습</strong>
        {busy && <Loader2 className="h-3 w-3 animate-spin" />}
        {(problem || error) && <span className="text-red-600">{problem || error}</span>}
        {url && !problem && (
          <a className="ml-auto underline" href={url} target="_blank" rel="noreferrer">
            새 창에서 보기
          </a>
        )}
      </div>
      {url ? (
        <iframe title="거래명세표 미리보기" src={`${url}#toolbar=0&navpanes=0&view=FitH`} className={`w-full h-[74vh] bg-white ${problem ? "opacity-40" : ""}`} />
      ) : (
        <div className="h-[40vh] flex items-center justify-center text-xs text-muted-foreground">{problem ? "저장할 수 있는 상태가 되면 보여 드립니다." : "만드는 중…"}</div>
      )}
    </div>
  );
}

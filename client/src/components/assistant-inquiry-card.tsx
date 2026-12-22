// AI 비서가 만든 영업 인콰이어리 카드(신규 등록 / 기존 건에 메모·변경).
// AI는 초안만 만든다. 저장은 사용자가 이 카드의 버튼을 눌러야만 실행된다.
// 신규 = 인콰이어리 추가 화면과 같은 POST /api/inquiries, 메모 = POST /api/inquiries/:id/memos, 변경 = PATCH /api/inquiries/:id.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { AlertTriangle, CheckCircle2, ClipboardList, ExternalLink, Loader2, X } from "lucide-react";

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
type Contact = { id: string; name: string; phone: string | null; email: string | null };
type Region = "domestic" | "overseas";

export type InquiryDraft = {
  kind: "inquiry";
  id: string;
  customer: {
    id: string | null;
    name: string;
    match: "exact" | "candidates" | "none";
    candidates: Array<{ id: string; name: string; usage: Record<string, number> }>;
    region: Region;
  };
  contacts: Contact[];
  customerInfo: Record<string, { region: Region; contacts: Contact[]; existing: Brief[] }>;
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
    region: Region;
  };
  note: string | null;
  existing: Brief[];
  nextNumberPreview: string | null;
  warnings: string[];
};

export type InquiryUpdateDraft = {
  kind: "inquiry_update";
  id: string;
  query: string;
  candidates: Brief[];
  selectedId: string | null;
  note: string | null;
  changes: Partial<Record<ChangeKey, string | number>>;
  warnings: string[];
};

const PROBABILITY = ["미설정", "1. 문의", "2. 미팅", "3. 사양협의", "4. 비딩", "5. 발주전"];
const STATUS: Record<string, string> = { active: "진행중", quoted: "견적", won: "수주", lost: "실주", none: "미설정" };
const MATERIALS = ["steel", "플라스틱", "고무류"];
const INDUSTRIES = ["자동차", "전기", "전자부품", "화장품", "기타"];

// 저장 결과는 대화 기록과 따로 보관(새로고침해도 '저장됨'이 유지되게) — 발주서 카드와 같은 저장소
type SavedState = { inquiryId: string; inquiryNumber: string; what: string };
const SAVED_KEY = "assistant-proposals-v1";
function loadSaved(id: string): SavedState | null {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) || "{}")[id] ?? null;
  } catch {
    return null;
  }
}
function storeSaved(id: string, s: SavedState) {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED_KEY) || "{}");
    all[id] = s;
    localStorage.setItem(SAVED_KEY, JSON.stringify(all));
  } catch {}
}
function refreshInquiries() {
  queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").startsWith("/api/inquiries") });
  queryClient.invalidateQueries({ queryKey: ["/api/dashboard"] });
}

const briefLabel = (b: Brief) =>
  `${b.inquiryNumber} ${b.customerName}${b.productInfo ? ` · ${b.productInfo}` : ""}`;
const briefMeta = (b: Brief) =>
  [
    STATUS[b.status ?? "none"] ?? b.status,
    b.probability ? PROBABILITY[b.probability] : null,
    b.expectedDate ? `예상 ${b.expectedDate}` : null,
    b.memoCount ? `메모 ${b.memoCount}건${b.lastMemoAt ? `(최근 ${b.lastMemoAt})` : ""}` : "메모 없음",
  ]
    .filter(Boolean)
    .join(" · ");

function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5 text-xs space-y-0.5">
      {items.map((w, i) => (
        <div key={i} className="flex gap-1">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
          {w}
        </div>
      ))}
    </div>
  );
}

function Header({ title, saved, right }: { title: string; saved: SavedState | null; right?: string | null }) {
  return (
    <div className="flex items-center gap-2 px-3 py-2 border-b bg-muted/40 rounded-t-lg">
      <ClipboardList className="h-4 w-4" />
      <strong>{title}</strong>
      {saved ? (
        <span className="ml-auto flex items-center gap-1 text-green-700 text-xs">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {saved.what} {saved.inquiryNumber}
        </span>
      ) : (
        <span className="ml-auto text-xs text-muted-foreground">저장 전{right ? ` · ${right}` : ""}</span>
      )}
    </div>
  );
}

function SavedLinks({ saved }: { saved: SavedState }) {
  return (
    <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
      <a href={`/inquiries?selected=${saved.inquiryId}`} data-testid="link-inquiry-draft-open">
        <ExternalLink className="h-3 w-3 mr-1" />
        인콰이어리 열기
      </a>
    </Button>
  );
}

const sel = "h-7 border rounded-md px-1 text-xs bg-background";

// ─────────────────────────── 신규 인콰이어리 ───────────────────────────

export function InquiryDraftCard({ draft }: { draft: InquiryDraft }) {
  const [inq, setInq] = useState(draft.inquiry);
  // 고객사: exact면 연결된 상태, 후보가 있으면 고를 때까지 저장 불가, 없으면 새 고객사
  const [customerId, setCustomerId] = useState<string | null>(draft.customer.id);
  const [newCustomer, setNewCustomer] = useState(draft.customer.match === "none");
  const [contact, setContact] = useState(draft.contact);
  const [note, setNote] = useState(draft.note ?? "");
  const [showSpec, setShowSpec] = useState(
    !!(draft.inquiry.productWidth || draft.inquiry.productDepth || draft.inquiry.productHeight || draft.inquiry.weight ||
      draft.inquiry.material || draft.inquiry.productType || draft.inquiry.industry || draft.inquiry.supplySpeed),
  );
  const [saved, setSaved] = useState<SavedState | null>(() => loadSaved(draft.id));
  const [confirming, setConfirming] = useState<null | "new" | Brief>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = !!saved;

  const info = customerId ? draft.customerInfo[customerId] : undefined;
  const contacts = info?.contacts ?? [];
  const existing = info?.existing ?? [];
  const region: Region = info?.region === "overseas" || inq.region === "overseas" ? "overseas" : "domestic";

  function pickCustomer(id: string | null, name: string) {
    setCustomerId(id);
    setNewCustomer(id === null);
    setInq((x) => ({ ...x, customerName: name }));
    // 고른 고객사에 같은 이름 담당자가 있으면 연결
    const list = id ? draft.customerInfo[id]?.contacts ?? [] : [];
    const same = contact.name ? list.find((c) => c.name.replace(/\s/g, "") === contact.name!.replace(/\s/g, "")) : undefined;
    setContact((c) => (same ? { companyId: same.id, name: same.name, phone: same.phone, email: same.email } : { ...c, companyId: null }));
  }

  const problems: string[] = [];
  if (!inq.customerName.trim()) problems.push("고객사");
  if (!customerId && !newCustomer) problems.push("고객사 선택");
  const canSave = problems.length === 0 && !saved;

  async function saveNew() {
    setSaving(true);
    setError(null);
    try {
      const res = await apiRequest("POST", "/api/inquiries", {
        ...inq,
        customerName: inq.customerName.trim(),
        inquiryNumber: "",
        region,
        customerId,
        companyId: contact.companyId,
        _contactName: contact.companyId ? null : contact.name || null,
        _contactPhone: contact.companyId ? null : contact.phone || null,
        _contactEmail: contact.companyId ? null : contact.email || null,
        productInfo: inq.productInfo || null,
        expectedDate: inq.expectedDate || null,
        deliveryDate: inq.deliveryDate || null,
        memo: inq.memo || null,
      });
      const created = await res.json();
      let what = "저장됨";
      if (note.trim()) {
        try {
          await apiRequest("POST", `/api/inquiries/${created.id}/memos`, { content: note.trim() });
        } catch (e: any) {
          what = "저장됨(메모 실패)";
          setError(`인콰이어리는 저장됐지만 메모를 남기지 못했습니다: ${e.message || e}`);
        }
      }
      const s = { inquiryId: created.id, inquiryNumber: created.inquiryNumber || "", what };
      storeSaved(draft.id, s);
      setSaved(s);
      setConfirming(null);
      refreshInquiries();
    } catch (e: any) {
      setError(e.message || "저장 실패");
    } finally {
      setSaving(false);
    }
  }

  async function saveMemoTo(b: Brief) {
    setSaving(true);
    setError(null);
    try {
      await apiRequest("POST", `/api/inquiries/${b.id}/memos`, { content: note.trim() });
      const s = { inquiryId: b.id, inquiryNumber: b.inquiryNumber, what: "기존 건에 메모 저장됨" };
      storeSaved(draft.id, s);
      setSaved(s);
      setConfirming(null);
      refreshInquiries();
    } catch (e: any) {
      setError(e.message || "저장 실패");
    } finally {
      setSaving(false);
    }
  }

  const set = (k: keyof InquiryDraft["inquiry"]) => (e: { target: { value: string } }) =>
    setInq((x) => ({ ...x, [k]: e.target.value || null }));

  return (
    <div className="border rounded-lg bg-background text-sm" data-testid={`card-inquiry-draft-${draft.id}`}>
      <Header title="인콰이어리 초안" saved={saved} right={draft.nextNumberPreview && `예상 번호 ${draft.nextNumberPreview}`} />
      <div className="p-3 space-y-2">
        {!saved && <Warnings items={draft.warnings} />}

        <div className="grid grid-cols-[80px_1fr] gap-x-2 gap-y-1.5 items-center text-xs">
          <span className="text-muted-foreground">고객사</span>
          <div className="space-y-1">
            <Input
              className="h-7 text-xs"
              value={inq.customerName}
              disabled={locked || !!customerId}
              onChange={(e) => setInq((x) => ({ ...x, customerName: e.target.value }))}
              data-testid="input-inquiry-draft-customer"
            />
            {!locked && draft.customer.candidates.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {draft.customer.candidates.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`border rounded px-1.5 py-0.5 ${customerId === c.id ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}
                    onClick={() => pickCustomer(c.id, c.name)}
                    title={Object.entries(c.usage).map(([k, v]) => `${k} ${v}건`).join(", ")}
                  >
                    {c.name}
                  </button>
                ))}
                <button
                  type="button"
                  className={`border rounded px-1.5 py-0.5 ${newCustomer ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}
                  onClick={() => pickCustomer(null, draft.customer.name)}
                >
                  새 고객사 '{draft.customer.name}'
                </button>
              </div>
            )}
            <div className="text-[11px] text-muted-foreground">
              {customerId
                ? `고객사 목록과 연결됨${region === "overseas" ? " · 해외" : ""}`
                : newCustomer
                  ? "저장하면 새 고객사로 등록됩니다"
                  : "위에서 고객사를 고르세요"}
              {!locked && customerId && draft.customer.match === "exact" && (
                <button type="button" className="ml-2 underline" onClick={() => pickCustomer(null, inq.customerName)}>
                  연결 해제
                </button>
              )}
            </div>
          </div>

          <span className="text-muted-foreground">담당자</span>
          <div className="space-y-1">
            {contacts.length > 0 && (
              <select
                className={sel}
                value={contact.companyId ?? ""}
                disabled={locked}
                onChange={(e) => {
                  const c = contacts.find((x) => x.id === e.target.value);
                  setContact(c ? { companyId: c.id, name: c.name, phone: c.phone, email: c.email } : { companyId: null, name: "", phone: null, email: null });
                }}
              >
                <option value="">{contact.companyId ? "선택 안 함" : "새 담당자 입력 / 선택 안 함"}</option>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.phone ? ` · ${c.phone}` : ""}
                  </option>
                ))}
              </select>
            )}
            {!contact.companyId && (
              <div className="grid grid-cols-3 gap-1">
                <Input className="h-7 text-xs" placeholder="이름" value={contact.name ?? ""} disabled={locked} onChange={(e) => setContact((c) => ({ ...c, name: e.target.value }))} />
                <Input className="h-7 text-xs" placeholder="전화" value={contact.phone ?? ""} disabled={locked} onChange={(e) => setContact((c) => ({ ...c, phone: e.target.value }))} />
                <Input className="h-7 text-xs" placeholder="이메일" value={contact.email ?? ""} disabled={locked} onChange={(e) => setContact((c) => ({ ...c, email: e.target.value }))} />
              </div>
            )}
            {contact.companyId && (
              <div className="text-[11px] text-muted-foreground">{[contact.phone, contact.email].filter(Boolean).join(" · ") || "연락처 없음"}</div>
            )}
          </div>

          <span className="text-muted-foreground">제품정보</span>
          <Input className="h-7 text-xs" value={inq.productInfo ?? ""} disabled={locked} onChange={set("productInfo")} data-testid="input-inquiry-draft-product" />

          <span className="text-muted-foreground">단계 · 상태</span>
          <div className="flex gap-2">
            <select className={sel} value={inq.probability} disabled={locked} onChange={(e) => setInq((x) => ({ ...x, probability: Number(e.target.value) }))}>
              {PROBABILITY.map((l, i) => (
                <option key={i} value={i}>
                  {l}
                </option>
              ))}
            </select>
            <select className={sel} value={inq.status} disabled={locked} onChange={(e) => setInq((x) => ({ ...x, status: e.target.value }))}>
              {["active", "quoted", "won", "lost"].map((s) => (
                <option key={s} value={s}>
                  {STATUS[s]}
                </option>
              ))}
            </select>
          </div>

          <span className="text-muted-foreground">예상 · 납품</span>
          <div className="flex gap-2">
            <Input type="date" className="h-7 text-xs w-36" value={inq.expectedDate ?? ""} disabled={locked} onChange={set("expectedDate")} title="예상일자" />
            <Input type="date" className="h-7 text-xs w-36" value={inq.deliveryDate ?? ""} disabled={locked} onChange={set("deliveryDate")} title="납품일자" />
          </div>

          <span className="text-muted-foreground" title="인콰이어리 목록에 보이는 한 줄 메모">목록 메모</span>
          <Input className="h-7 text-xs" value={inq.memo ?? ""} disabled={locked} onChange={set("memo")} placeholder="목록에 보이는 한 줄 (비워도 됨)" />
        </div>

        {!showSpec && !locked && (
          <button type="button" className="text-xs text-muted-foreground hover:text-foreground underline" onClick={() => setShowSpec(true)}>
            제품 사양 입력(크기·무게·재질·분야·공급속도)
          </button>
        )}
        {showSpec && (
          <div className="grid grid-cols-4 gap-1 text-xs">
            <Input className="h-7 text-xs" placeholder="가로 mm" value={inq.productWidth ?? ""} disabled={locked} onChange={set("productWidth")} />
            <Input className="h-7 text-xs" placeholder="세로 mm" value={inq.productDepth ?? ""} disabled={locked} onChange={set("productDepth")} />
            <Input className="h-7 text-xs" placeholder="높이 mm" value={inq.productHeight ?? ""} disabled={locked} onChange={set("productHeight")} />
            <Input className="h-7 text-xs" placeholder="무게 g" value={inq.weight ?? ""} disabled={locked} onChange={set("weight")} />
            <select className={sel} value={inq.material ?? ""} disabled={locked} onChange={set("material")}>
              <option value="">재질</option>
              {MATERIALS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <Input className="h-7 text-xs" placeholder="종류" value={inq.productType ?? ""} disabled={locked} onChange={set("productType")} />
            <select className={sel} value={inq.industry ?? ""} disabled={locked} onChange={set("industry")}>
              <option value="">분야</option>
              {INDUSTRIES.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <Input className="h-7 text-xs" placeholder="공급속도 ea/min" value={inq.supplySpeed ?? ""} disabled={locked} onChange={set("supplySpeed")} />
          </div>
        )}

        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">메모 이력에 남길 내용 (날짜와 함께 저장)</div>
          <Textarea className="text-xs min-h-[60px]" value={note} disabled={locked} onChange={(e) => setNote(e.target.value)} placeholder="비워 두면 메모는 남기지 않습니다" data-testid="input-inquiry-draft-note" />
        </div>

        {!locked && existing.length > 0 && (
          <div className="border rounded-md px-2 py-1.5 text-xs space-y-1">
            <div className="text-muted-foreground">이 고객사의 진행 중인 건 — 같은 건이면 새로 만들지 말고 메모만 남기세요</div>
            {existing.map((b) => (
              <div key={b.id} className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <a className="underline" href={`/inquiries?selected=${b.id}`} target="_blank" rel="noreferrer">
                    {briefLabel(b)}
                  </a>
                  <div className="text-[11px] text-muted-foreground">{briefMeta(b)}</div>
                </div>
                <Button size="sm" variant="outline" className="h-6 text-[11px] px-2" disabled={!note.trim() || saving} onClick={() => setConfirming(b)}>
                  여기에 메모만
                </Button>
              </div>
            ))}
          </div>
        )}

        {error && <div className="text-xs text-red-600 bg-red-50 rounded px-2 py-1">{error}</div>}

        {!saved && !confirming && (
          <div className="flex items-center gap-2">
            <Button size="sm" className="h-7 text-xs" disabled={!canSave} onClick={() => setConfirming("new")} data-testid="button-inquiry-draft-save">
              인콰이어리 저장
            </Button>
            {problems.length > 0 && <span className="text-[11px] text-red-600">{problems.join(", ")}이(가) 필요합니다</span>}
          </div>
        )}
        {!saved && confirming && (
          <div className="border border-primary/40 bg-primary/5 rounded-md px-2 py-2 text-xs space-y-1.5">
            {confirming === "new" ? (
              <div>
                저장하면 영업번호가 매겨지고, 인콰이어리 추가와 똑같이 <strong>OneDrive 영업 폴더</strong>가 만들어지고 텔레그램 알림이 갑니다.
                {newCustomer && " 고객사 목록에 없는 이름이면 새 고객사로 등록됩니다."}
                {!contact.companyId && contact.name && " 담당자는 새 연락처로 추가됩니다."}
                {note.trim() && " 메모 이력도 함께 남깁니다."}
              </div>
            ) : (
              <div>
                <strong>{briefLabel(confirming)}</strong>에 메모만 남깁니다. 새 인콰이어리는 만들지 않습니다.
              </div>
            )}
            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-7 text-xs"
                onClick={() => (confirming === "new" ? saveNew() : saveMemoTo(confirming))}
                disabled={saving}
                data-testid="button-inquiry-draft-confirm"
              >
                {saving ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}저장 확인
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setConfirming(null)} disabled={saving}>
                취소
              </Button>
            </div>
          </div>
        )}
        {saved && <SavedLinks saved={saved} />}
      </div>
    </div>
  );
}

// ─────────────────────── 기존 인콰이어리에 메모·변경 ───────────────────────

type ChangeKey = "probability" | "status" | "expectedDate" | "deliveryDate" | "productInfo" | "memo";
const CHANGE_LABEL: Record<ChangeKey, string> = {
  probability: "단계",
  status: "상태",
  expectedDate: "예상일자",
  deliveryDate: "납품일자",
  productInfo: "제품정보",
  memo: "목록 메모",
};
function showValue(k: ChangeKey, v: unknown) {
  if (v === null || v === undefined || v === "") return "없음";
  if (k === "probability") return PROBABILITY[Number(v)] ?? String(v);
  if (k === "status") return STATUS[String(v)] ?? String(v);
  return String(v);
}

export function InquiryUpdateCard({ draft }: { draft: InquiryUpdateDraft }) {
  const [selectedId, setSelectedId] = useState<string | null>(draft.selectedId);
  const [note, setNote] = useState(draft.note ?? "");
  const [changes, setChanges] = useState(draft.changes);
  const [saved, setSaved] = useState<SavedState | null>(() => loadSaved(draft.id));
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = !!saved;

  const target = draft.candidates.find((b) => b.id === selectedId) ?? null;
  const keys = Object.keys(changes) as ChangeKey[];
  const problems: string[] = [];
  if (!target) problems.push("대상 인콰이어리 선택");
  if (!note.trim() && keys.length === 0) problems.push("메모 또는 바꿀 값");
  const canSave = problems.length === 0 && !saved;

  const setChange = (k: ChangeKey, v: string | number) => setChanges((c) => ({ ...c, [k]: v }));
  const dropChange = (k: ChangeKey) =>
    setChanges((c) => {
      const n = { ...c };
      delete n[k];
      return n;
    });

  async function save() {
    if (!target) return;
    setSaving(true);
    setError(null);
    const done: string[] = [];
    try {
      if (note.trim()) {
        await apiRequest("POST", `/api/inquiries/${target.id}/memos`, { content: note.trim() });
        done.push("메모");
      }
      if (keys.length) {
        const body: Record<string, unknown> = {};
        for (const k of keys) body[k] = k === "probability" ? Number(changes[k]) : changes[k] || null;
        await apiRequest("PATCH", `/api/inquiries/${target.id}`, body);
        done.push("변경");
      }
      const s = { inquiryId: target.id, inquiryNumber: target.inquiryNumber, what: `${done.join("·")} 저장됨` };
      storeSaved(draft.id, s);
      setSaved(s);
      setConfirming(false);
      refreshInquiries();
    } catch (e: any) {
      setError(`${done.length ? `${done.join("·")}은(는) 저장됐지만 ` : ""}${e.message || "저장 실패"}`);
      if (done.length) refreshInquiries();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="border rounded-lg bg-background text-sm" data-testid={`card-inquiry-update-${draft.id}`}>
      <Header title="인콰이어리 메모·변경" saved={saved} right={target?.inquiryNumber} />
      <div className="p-3 space-y-2">
        {!saved && <Warnings items={draft.warnings} />}

        {draft.candidates.length > 0 && (
          <div className="space-y-1 text-xs">
            <div className="text-muted-foreground">대상 인콰이어리{draft.candidates.length > 1 && !locked ? " — 하나를 고르세요" : ""}</div>
            {(locked && target ? [target] : draft.candidates).map((b) => (
              <label
                key={b.id}
                className={`flex gap-2 items-start border rounded-md px-2 py-1 cursor-pointer ${selectedId === b.id ? "border-primary bg-primary/5" : "hover:bg-accent"}`}
              >
                <input type="radio" className="mt-0.5" checked={selectedId === b.id} disabled={locked} onChange={() => setSelectedId(b.id)} />
                <div className="min-w-0">
                  <div>{briefLabel(b)}</div>
                  <div className="text-[11px] text-muted-foreground">{briefMeta(b)}</div>
                </div>
              </label>
            ))}
          </div>
        )}

        {!locked && target && keys.length < 6 && (
          <select
            className={sel}
            value=""
            onChange={(e) => {
              const k = e.target.value as ChangeKey;
              if (!k) return;
              const cur = (target as any)[k];
              setChange(k, k === "probability" ? Number(cur ?? 0) : k === "status" ? cur || "active" : cur ?? "");
            }}
            data-testid="select-inquiry-update-add"
          >
            <option value="">+ 바꿀 항목 추가</option>
            {(Object.keys(CHANGE_LABEL) as ChangeKey[])
              .filter((k) => !(k in changes))
              .map((k) => (
                <option key={k} value={k}>
                  {CHANGE_LABEL[k]}
                </option>
              ))}
          </select>
        )}

        {keys.length > 0 && (
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-muted">
                <th className="border px-1 py-1 text-left w-20">항목</th>
                <th className="border px-1 py-1 text-left">지금</th>
                <th className="border px-1 py-1 text-left">바꿀 값</th>
                {!locked && <th className="border w-7" />}
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k}>
                  <td className="border px-1 py-1">{CHANGE_LABEL[k]}</td>
                  <td className="border px-1 py-1 text-muted-foreground">{target ? showValue(k, (target as any)[k]) : "-"}</td>
                  <td className="border p-0.5">
                    {k === "probability" ? (
                      <select className={sel} value={Number(changes[k])} disabled={locked} onChange={(e) => setChange(k, Number(e.target.value))}>
                        {PROBABILITY.map((l, i) => (
                          <option key={i} value={i}>
                            {l}
                          </option>
                        ))}
                      </select>
                    ) : k === "status" ? (
                      <select className={sel} value={String(changes[k])} disabled={locked} onChange={(e) => setChange(k, e.target.value)}>
                        {["active", "quoted", "won", "lost"].map((s) => (
                          <option key={s} value={s}>
                            {STATUS[s]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <Input
                        type={k === "expectedDate" || k === "deliveryDate" ? "date" : "text"}
                        className="h-6 text-xs"
                        value={String(changes[k] ?? "")}
                        disabled={locked}
                        onChange={(e) => setChange(k, e.target.value)}
                      />
                    )}
                  </td>
                  {!locked && (
                    <td className="border text-center">
                      <button type="button" className="p-0.5 hover:text-red-600" onClick={() => dropChange(k)} title="이 변경 빼기">
                        <X className="h-3 w-3" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">메모 이력에 남길 내용 (날짜와 함께 저장)</div>
          <Textarea className="text-xs min-h-[60px]" value={note} disabled={locked} onChange={(e) => setNote(e.target.value)} placeholder="비워 두면 메모는 남기지 않습니다" data-testid="input-inquiry-update-note" />
        </div>

        {error && <div className="text-xs text-red-600 bg-red-50 rounded px-2 py-1">{error}</div>}

        {!saved && !confirming && (
          <div className="flex items-center gap-2">
            <Button size="sm" className="h-7 text-xs" disabled={!canSave} onClick={() => setConfirming(true)} data-testid="button-inquiry-update-save">
              저장
            </Button>
            {problems.length > 0 && <span className="text-[11px] text-red-600">{problems.join(", ")}이(가) 필요합니다</span>}
          </div>
        )}
        {!saved && confirming && target && (
          <div className="border border-primary/40 bg-primary/5 rounded-md px-2 py-2 text-xs space-y-1.5">
            <div>
              <strong>{briefLabel(target)}</strong>에
              {note.trim() ? " 메모를 남기고" : ""}
              {keys.length ? ` ${keys.map((k) => CHANGE_LABEL[k]).join("·")}을(를) 바꿉니다(OneDrive 영업 폴더 정보도 갱신${changes.status && changes.status !== target.status ? ", 상태 변경 텔레그램 알림" : ""}).` : "."}
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="h-7 text-xs" onClick={save} disabled={saving} data-testid="button-inquiry-update-confirm">
                {saving ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}저장 확인
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setConfirming(false)} disabled={saving}>
                취소
              </Button>
            </div>
          </div>
        )}
        {saved && <SavedLinks saved={saved} />}
      </div>
    </div>
  );
}

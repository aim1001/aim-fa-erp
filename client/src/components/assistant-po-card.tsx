// AI 비서가 만든 발주서 초안 카드.
// AI는 초안만 만든다. 저장(POST /api/purchase-orders)과 메일 발송(POST /api/purchase-orders/:id/send-email)은
// 사용자가 이 카드의 버튼을 눌러야만 실행된다. 신규 발주 화면과 같은 API·같은 값 구성을 쓴다.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { AlertTriangle, CheckCircle2, FileText, Loader2, Mail, Plus, Trash2, ExternalLink } from "lucide-react";

export type PoDraftItem = {
  itemCode: string | null;
  itemName: string;
  spec: string | null;
  brand: string | null;
  category1: string | null;
  quantity: number;
  unitPrice: number;
  amount: number;
  priceSource: string;
  warnings: string[];
};

export type PoDraft = {
  kind: "purchase_order";
  id: string;
  vendor: {
    id: string | null;
    name: string;
    match: string;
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
  nextOrderNumberPreview: string | null;
  warnings: string[];
};

// 저장·발송 결과는 대화 기록과 따로 보관(새로고침해도 '저장됨'이 유지되게)
type SavedState = { orderId: string; orderNumber: string; sentTo?: string; sentAt?: string };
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

const won = (n: number) => `${Math.round(n || 0).toLocaleString()}원`;

export function PurchaseOrderDraftCard({ draft }: { draft: PoDraft }) {
  const [order, setOrder] = useState(draft.order);
  const [items, setItems] = useState<PoDraftItem[]>(draft.items);
  const [saved, setSaved] = useState<SavedState | null>(() => loadSaved(draft.id));
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState({ to: "", cc: "", subject: "", body: "" });
  const [sending, setSending] = useState(false);

  const { data: settings } = useQuery<any>({ queryKey: ["/api/company-settings"] });

  useEffect(() => setSaved(loadSaved(draft.id)), [draft.id]);

  const supplyAmount = useMemo(() => items.reduce((s, i) => s + (i.quantity || 0) * (i.unitPrice || 0), 0), [items]);
  const taxAmount = Math.round(supplyAmount * 0.1); // 신규 발주 화면과 같은 계산
  const totalAmount = supplyAmount + taxAmount;

  const problems: string[] = [];
  if (!order.vendor.trim()) problems.push("매입처");
  if (!order.expectedDeliveryDate) problems.push("납품 예정일");
  if (items.length === 0 || items.some((i) => !i.itemName.trim())) problems.push("품목명");
  if (items.some((i) => !i.quantity || i.quantity < 1)) problems.push("수량");
  const canSave = problems.length === 0 && !saved;
  const locked = !!saved;

  const setItem = (idx: number, patch: Partial<PoDraftItem>) =>
    setItems((xs) => xs.map((x, i) => (i === idx ? { ...x, ...patch } : x)));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const body = {
        orderNumber: null,
        vendor: order.vendor.trim(),
        vendorId: order.vendorId,
        vendorContactId: order.vendorContactId,
        description: order.description || items.map((i) => i.itemName).join(", "),
        supplyAmount: supplyAmount || null,
        taxAmount: taxAmount || null,
        totalAmount: totalAmount || null,
        status: order.status,
        orderDate: order.orderDate,
        expectedDeliveryDate: order.expectedDeliveryDate,
        paymentDate: null,
        year: order.year,
        staffId: order.staffId,
        contactPerson: order.contactPerson,
        paymentTerms: order.paymentTerms || null,
        deliveryLocation: order.deliveryLocation,
        warrantyTerms: order.warrantyTerms,
        memo: order.memo || null,
        items: items.map((i, idx) => ({
          itemCode: i.itemCode || null,
          itemName: i.itemName.trim(),
          spec: i.spec || null,
          brand: i.brand || null,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          amount: i.quantity * i.unitPrice,
          category1: i.category1 || null,
          sortOrder: idx,
          isAdjustment: false,
        })),
      };
      const res = await apiRequest("POST", "/api/purchase-orders", body);
      const data = await res.json();
      const s: SavedState = { orderId: data.order.id, orderNumber: data.order.orderNumber || "" };
      storeSaved(draft.id, s);
      setSaved(s);
      setConfirming(false);
      queryClient.invalidateQueries({ queryKey: ["/api/purchase-orders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/payments"] });
    } catch (e: any) {
      setError(e.message || "저장 실패");
    } finally {
      setSaving(false);
    }
  }

  // 발주 상세 화면의 [이메일 발송]과 같은 기본값
  function openEmail() {
    if (!saved) return;
    const contact = draft.vendor.contacts.find((c) => c.id === order.vendorContactId);
    const label = String(settings?.companyName || "").replace(/^주식회사\s*/, "").replace(/\s*주식회사$/, "");
    let body = settings?.poEmailTemplate || "";
    if (body)
      body = body
        .replace(/\{발주번호\}/g, saved.orderNumber)
        .replace(/\{입고일자\}/g, order.expectedDeliveryDate || "")
        .replace(/\{구매처명\}/g, order.vendor)
        .replace(/\{담당자명\}/g, order.contactPerson || "");
    setEmail({
      to: contact?.email || draft.vendor.email || draft.vendor.contacts.find((c) => c.email)?.email || "",
      cc: settings?.poAutoCc || "",
      subject: `${label ? `[${label}-발주서]` : "[발주서]"} ${saved.orderNumber} - 발주 안내`,
      body,
    });
    setEmailOpen(true);
  }

  async function sendEmail() {
    if (!saved) return;
    setSending(true);
    setError(null);
    try {
      await apiRequest("POST", `/api/purchase-orders/${saved.orderId}/send-email`, email);
      const s = { ...saved, sentTo: email.to, sentAt: new Date().toLocaleString("ko-KR") };
      storeSaved(draft.id, s);
      setSaved(s);
      setEmailOpen(false);
    } catch (e: any) {
      setError(e.message || "발송 실패");
    } finally {
      setSending(false);
    }
  }

  const allWarnings = [...draft.warnings];
  return (
    <div className="border rounded-lg bg-background text-sm" data-testid={`card-po-draft-${draft.id}`}>
      <div className="flex items-center gap-2 px-3 py-2 border-b bg-muted/40 rounded-t-lg">
        <FileText className="h-4 w-4" />
        <strong>발주서 초안</strong>
        {saved ? (
          <span className="ml-auto flex items-center gap-1 text-green-700 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5" />
            저장됨 {saved.orderNumber}
            {saved.sentTo && ` · 메일 발송 ${saved.sentTo}`}
          </span>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">
            저장 전{draft.nextOrderNumberPreview && ` · 예상 번호 ${draft.nextOrderNumberPreview}`}
          </span>
        )}
      </div>

      <div className="p-3 space-y-2">
        {allWarnings.length > 0 && !saved && (
          <div className="bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5 text-xs space-y-0.5">
            {allWarnings.map((w, i) => (
              <div key={i} className="flex gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                {w}
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-[80px_1fr] gap-x-2 gap-y-1.5 items-center text-xs">
          <span className="text-muted-foreground">매입처</span>
          <div className="space-y-1">
            <Input
              className="h-7 text-xs"
              value={order.vendor}
              disabled={locked}
              onChange={(e) => setOrder((o) => ({ ...o, vendor: e.target.value, vendorId: null }))}
              data-testid="input-po-draft-vendor"
            />
            {!locked && draft.vendor.candidates.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {draft.vendor.candidates.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`border rounded px-1.5 py-0.5 ${order.vendorId === c.id ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}
                    onClick={() => setOrder((o) => ({ ...o, vendor: c.name, vendorId: c.id }))}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            )}
            <div className="text-[11px] text-muted-foreground">{order.vendorId ? "거래처 목록과 연결됨" : "거래처 목록에 연결되지 않음(이름만 저장)"}</div>
          </div>

          {draft.vendor.contacts.length > 0 && (
            <>
              <span className="text-muted-foreground">담당자</span>
              <select
                className="h-7 border rounded-md px-1 text-xs bg-background"
                value={order.vendorContactId ?? ""}
                disabled={locked}
                onChange={(e) => setOrder((o) => ({ ...o, vendorContactId: e.target.value || null }))}
              >
                <option value="">선택 안 함</option>
                {draft.vendor.contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.email ? ` (${c.email})` : ""}
                  </option>
                ))}
              </select>
            </>
          )}

          <span className="text-muted-foreground">설명</span>
          <Input className="h-7 text-xs" value={order.description} disabled={locked} onChange={(e) => setOrder((o) => ({ ...o, description: e.target.value }))} />

          <span className="text-muted-foreground">납품 예정일</span>
          <div className="flex gap-2 items-center">
            <Input
              type="date"
              className={`h-7 text-xs w-40 ${!order.expectedDeliveryDate ? "border-red-400" : ""}`}
              value={order.expectedDeliveryDate ?? ""}
              disabled={locked}
              onChange={(e) => setOrder((o) => ({ ...o, expectedDeliveryDate: e.target.value || null }))}
              data-testid="input-po-draft-delivery"
            />
            <select
              className="h-7 border rounded-md px-1 text-xs bg-background"
              value={order.status}
              disabled={locked}
              onChange={(e) => setOrder((o) => ({ ...o, status: e.target.value as "일반" | "수입" }))}
            >
              <option value="일반">일반</option>
              <option value="수입">수입</option>
            </select>
          </div>

          <span className="text-muted-foreground">결제조건</span>
          <Input className="h-7 text-xs" value={order.paymentTerms} disabled={locked} onChange={(e) => setOrder((o) => ({ ...o, paymentTerms: e.target.value }))} />

          <span className="text-muted-foreground" title="발주서 PDF의 '비고'로 인쇄되어 업체에 전달됩니다">비고</span>
          <Input
            className="h-7 text-xs"
            value={order.memo ?? ""}
            disabled={locked}
            placeholder="PDF에 인쇄되어 업체에 전달됩니다"
            onChange={(e) => setOrder((o) => ({ ...o, memo: e.target.value }))}
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-muted">
                <th className="border px-1 py-1 text-left">품목</th>
                <th className="border px-1 py-1 text-left">규격</th>
                <th className="border px-1 py-1 w-14">수량</th>
                <th className="border px-1 py-1 w-24">단가</th>
                <th className="border px-1 py-1 w-24 text-right">금액</th>
                {!locked && <th className="border w-7" />}
              </tr>
            </thead>
            <tbody>
              {items.map((it, idx) => (
                <tr key={idx} className="align-top">
                  <td className="border p-0.5">
                    <Input className="h-6 text-xs border-0" value={it.itemName} disabled={locked} onChange={(e) => setItem(idx, { itemName: e.target.value })} />
                    {(it.warnings.length > 0 || it.priceSource) && !locked && (
                      <div className="px-1 text-[10px] text-muted-foreground leading-tight">
                        {it.priceSource}
                        {it.warnings.map((w, k) => (
                          <div key={k} className="text-amber-700">
                            ⚠ {w}
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="border p-0.5">
                    <Input className="h-6 text-xs border-0" value={it.spec ?? ""} disabled={locked} onChange={(e) => setItem(idx, { spec: e.target.value })} />
                  </td>
                  <td className="border p-0.5">
                    <Input
                      type="number"
                      min={1}
                      className="h-6 text-xs border-0 text-right"
                      value={it.quantity}
                      disabled={locked}
                      onChange={(e) => setItem(idx, { quantity: Math.max(0, parseInt(e.target.value) || 0) })}
                    />
                  </td>
                  <td className="border p-0.5">
                    <Input
                      type="number"
                      min={0}
                      className={`h-6 text-xs border-0 text-right ${!it.unitPrice ? "bg-red-50" : ""}`}
                      value={it.unitPrice}
                      disabled={locked}
                      onChange={(e) => setItem(idx, { unitPrice: Math.max(0, parseInt(e.target.value) || 0) })}
                    />
                  </td>
                  <td className="border px-1 py-1 text-right whitespace-nowrap">{(it.quantity * it.unitPrice).toLocaleString()}</td>
                  {!locked && (
                    <td className="border text-center">
                      <button type="button" className="p-0.5 hover:text-red-600" onClick={() => setItems((xs) => xs.filter((_, i) => i !== idx))} title="품목 삭제">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!locked && (
            <button
              type="button"
              className="mt-1 text-xs flex items-center gap-1 text-muted-foreground hover:text-foreground"
              onClick={() =>
                setItems((xs) => [
                  ...xs,
                  { itemCode: null, itemName: "", spec: null, brand: null, category1: null, quantity: 1, unitPrice: 0, amount: 0, priceSource: "", warnings: [] },
                ])
              }
            >
              <Plus className="h-3 w-3" />
              품목 추가
            </button>
          )}
        </div>

        <div className="flex justify-end gap-3 text-xs">
          <span>공급가 {won(supplyAmount)}</span>
          <span>세액 {won(taxAmount)}</span>
          <strong>합계 {won(totalAmount)}</strong>
        </div>

        {error && <div className="text-xs text-red-600 bg-red-50 rounded px-2 py-1">{error}</div>}

        {!saved && !confirming && (
          <div className="flex items-center gap-2">
            <Button size="sm" className="h-7 text-xs" disabled={!canSave} onClick={() => setConfirming(true)} data-testid="button-po-draft-save">
              발주서 저장
            </Button>
            {problems.length > 0 && <span className="text-[11px] text-red-600">{problems.join(", ")}을(를) 입력하세요</span>}
          </div>
        )}
        {!saved && confirming && (
          <div className="border border-primary/40 bg-primary/5 rounded-md px-2 py-2 text-xs space-y-1.5">
            <div>
              저장하면 발주번호가 매겨지고, 신규 발주와 똑같이 <strong>자금계획 지급 예정·구글 캘린더 입고 일정·OneDrive 발주 폴더</strong>가 만들어집니다. 메일은 아직 보내지 않습니다.
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="h-7 text-xs" onClick={save} disabled={saving} data-testid="button-po-draft-confirm-save">
                {saving ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}저장 확인
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setConfirming(false)} disabled={saving}>
                취소
              </Button>
            </div>
          </div>
        )}

        {saved && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <a href={`/api/purchase-orders/${saved.orderId}/download/pdf`} target="_blank" rel="noreferrer" data-testid="link-po-draft-pdf">
                <FileText className="h-3 w-3 mr-1" />
                PDF 보기
              </a>
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <a href="/purchase-orders">
                <ExternalLink className="h-3 w-3 mr-1" />
                발주 목록
              </a>
            </Button>
            {!emailOpen && (
              <Button size="sm" className="h-7 text-xs" onClick={openEmail} data-testid="button-po-draft-email">
                <Mail className="h-3 w-3 mr-1" />
                {saved.sentTo ? "메일 다시 보내기" : "메일 보내기"}
              </Button>
            )}
          </div>
        )}

        {saved && emailOpen && (
          <div className="border rounded-md p-2 space-y-1.5 text-xs" data-testid="form-po-draft-email">
            <div className="grid grid-cols-[50px_1fr] gap-x-2 gap-y-1 items-center">
              <span className="text-muted-foreground">받는 분</span>
              <Input className="h-7 text-xs" value={email.to} onChange={(e) => setEmail((m) => ({ ...m, to: e.target.value }))} placeholder="이메일 주소" />
              <span className="text-muted-foreground">참조</span>
              <Input className="h-7 text-xs" value={email.cc} onChange={(e) => setEmail((m) => ({ ...m, cc: e.target.value }))} />
              <span className="text-muted-foreground">제목</span>
              <Input className="h-7 text-xs" value={email.subject} onChange={(e) => setEmail((m) => ({ ...m, subject: e.target.value }))} />
            </div>
            <Textarea
              className="text-xs min-h-[90px]"
              value={email.body}
              onChange={(e) => setEmail((m) => ({ ...m, body: e.target.value }))}
              placeholder="비워 두면 기본 안내 문구로 보냅니다"
            />
            <div className="text-[11px] text-muted-foreground">발주서 PDF({saved.orderNumber})가 첨부됩니다.</div>
            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-7 text-xs"
                onClick={sendEmail}
                disabled={sending || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.to.trim())}
                data-testid="button-po-draft-send"
              >
                {sending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Mail className="h-3 w-3 mr-1" />}
                보내기
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEmailOpen(false)} disabled={sending}>
                취소
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

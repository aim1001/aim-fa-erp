import { useQuery, useMutation } from "@tanstack/react-query";
import { useState, useMemo, useEffect, useRef, type MutableRefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  FileText, Plus, Trash2, Search, Pencil, Check, X,
  Upload, FileDown, Package, Loader2, Star, Mail, Send, ArrowUpToLine, Copy, Lock,
  ChevronUp, ChevronDown,
} from "lucide-react";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { Quotation, QuotationItem, Inquiry, ItemMaster, CompanySettings } from "@shared/schema";
import { useDialogContainer } from "@/hooks/use-dialog-container";
import { UsdRateBar, parseNum } from "@/components/overseas-quote-editor";
import { num, fmtUsd } from "@shared/fx";
import { computeQuoteTotals, parseStoredNego, parseTruncUnit, quoteDiscountSnapshot, serializeNego, type QuoteNego } from "@shared/quotation-totals";
import { DEFAULT_NOTES_EN } from "@shared/quotation-en";

// 가격 영역(네고·절사)에 아직 저장 안 한 변경이 있으면 저장하는 함수. 저장할 게 없으면 null을 돌려준다.
// PDF·Excel·OneDrive·이메일·반영은 DB에 저장된 값으로 만들어지므로, 누르기 전에 이걸 먼저 불러 화면 금액과 맞춘다.
type PricingFlush = () => Promise<void> | null;
type PricingFlushRef = MutableRefObject<PricingFlush | null>;

function ContactCcPicker({ customerId, currentEmail, onSelect }: {
  customerId: string;
  currentEmail: string;
  onSelect: (email: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { data: contacts = [] } = useQuery<any[]>({
    queryKey: ["/api/companies/by-customer", customerId],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/companies/by-customer/${customerId}`);
      return res.json();
    },
    enabled: open,
  });

  const available = contacts.filter(c => c.email && c.email !== currentEmail);

  if (available.length === 0 && !open) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-5 text-xs text-muted-foreground px-1">
          + 담당자 추가
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2" align="end">
        <p className="text-xs font-medium mb-2 text-muted-foreground">담당자 선택</p>
        {available.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2 text-center">등록된 담당자 이메일이 없습니다</p>
        ) : (
          <div className="space-y-1">
            {available.map((c: any) => (
              <button
                key={c.id}
                onClick={() => { onSelect(c.email); setOpen(false); }}
                className="w-full text-left px-2 py-1.5 rounded hover:bg-muted text-sm"
              >
                <div className="font-medium text-xs">{c.contactName || "이름 없음"}</div>
                <div className="text-xs text-muted-foreground">{c.email}</div>
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function fmtNum(n: number | null | undefined) {
  if (n == null) return "0";
  return n.toLocaleString("ko-KR");
}

function calcMarginRate(unitPrice: number, costPrice: number): number {
  if (!unitPrice || !costPrice) return 0;
  return Math.round(((unitPrice - costPrice) / unitPrice) * 100);
}

function MarginBadge({ rate }: { rate: number }) {
  if (rate === 0) return <span className="text-muted-foreground text-xs">-</span>;
  const color = rate >= 30 ? "text-green-600" : rate >= 15 ? "text-yellow-600" : "text-red-500";
  return <span className={`text-xs font-medium ${color}`}>{rate}%</span>;
}

function ItemSearchPopover({ onSelect, disabled }: {
  onSelect: (item: ItemMaster) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [cat1Filter, setCat1Filter] = useState("all");
  const [cat2Filter, setCat2Filter] = useState("all");
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const { ref: containerRef, container: portalContainer } = useDialogContainer();

  const { data: allItems = [] } = useQuery<(ItemMaster & { inventory: any[]; documents: any[] })[]>({
    queryKey: ["/api/items"],
  });

  const activeItems = useMemo(() => allItems.filter(i => i.active !== false), [allItems]);

  const cat1List = useMemo(() => {
    const cats = new Set<string>();
    activeItems.forEach(i => { if (i.category1) cats.add(i.category1); });
    return Array.from(cats).sort();
  }, [activeItems]);

  const cat2List = useMemo(() => {
    const cats = new Set<string>();
    const base = cat1Filter === "all" ? activeItems : activeItems.filter(i => i.category1 === cat1Filter);
    base.forEach(i => { if (i.category2) cats.add(i.category2); });
    return Array.from(cats).sort();
  }, [activeItems, cat1Filter]);

  const filtered = useMemo(() => {
    let list = activeItems;
    if (cat1Filter !== "all") list = list.filter(i => i.category1 === cat1Filter);
    if (cat2Filter !== "all") list = list.filter(i => i.category2 === cat2Filter);
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(i =>
        i.itemName?.toLowerCase().includes(q) ||
        i.itemCode?.toLowerCase().includes(q) ||
        i.spec?.toLowerCase().includes(q)
      );
    }
    list = [...list].sort((a, b) => {
      const af = a.isFavorite ? 1 : 0;
      const bf = b.isFavorite ? 1 : 0;
      if (af !== bf) return bf - af;
      return (a.itemName || "").localeCompare(b.itemName || "");
    });
    return list.slice(0, 80);
  }, [activeItems, search, cat1Filter, cat2Filter]);

  const toggleFavoriteMutation = useMutation({
    mutationFn: async ({ id, isFavorite }: { id: string; isFavorite: boolean }) => {
      const res = await apiRequest("PATCH", `/api/items/${id}`, { isFavorite });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
    },
  });

  const handleReset = () => {
    setSearch("");
    setCat1Filter("all");
    setCat2Filter("all");
    setAddedIds(new Set());
  };

  return (
    <div ref={containerRef} className="inline-block">
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) handleReset(); }}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" disabled={disabled} data-testid="button-add-quotation-item">
          <Plus className="h-3 w-3 mr-1" />품목 추가
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[520px] p-0" align="start" container={portalContainer}>
        <div className="p-2 border-b space-y-1.5">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="품목코드, 품목명, 사양 검색..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="text-xs pl-7"
              autoFocus
              data-testid="input-item-search"
            />
          </div>
          <div>
            <div className="text-[10px] text-muted-foreground mb-1">대분류</div>
            <div className="flex gap-1 flex-wrap max-h-[72px] overflow-y-auto">
              <Button
                size="sm"
                variant={cat1Filter === "all" ? "default" : "outline"}
                className="text-[10px] px-2 py-0.5"
                onClick={() => { setCat1Filter("all"); setCat2Filter("all"); }}
                data-testid="button-cat1-all"
              >
                전체
              </Button>
              {cat1List.map(c => (
                <Button
                  key={c}
                  size="sm"
                  variant={cat1Filter === c ? "default" : "outline"}
                  className="text-[10px] px-2 py-0.5"
                  onClick={() => { setCat1Filter(c); setCat2Filter("all"); }}
                  data-testid={`button-cat1-${c}`}
                >
                  {c}
                </Button>
              ))}
            </div>
          </div>
          {cat2List.length > 0 && (
            <div>
              <div className="text-[10px] text-muted-foreground mb-1">소분류</div>
              <div className="flex gap-1 flex-wrap max-h-[72px] overflow-y-auto">
                <Button
                  size="sm"
                  variant={cat2Filter === "all" ? "default" : "outline"}
                  className="text-[10px] px-2 py-0.5"
                  onClick={() => setCat2Filter("all")}
                  data-testid="button-cat2-all"
                >
                  전체
                </Button>
                {cat2List.map(c => (
                  <Button
                    key={c}
                    size="sm"
                    variant={cat2Filter === c ? "default" : "outline"}
                    className="text-[10px] px-2 py-0.5"
                    onClick={() => setCat2Filter(c)}
                    data-testid={`button-cat2-${c}`}
                  >
                    {c}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="max-h-[400px] overflow-y-auto overscroll-contain">
          {filtered.length === 0 && (
            <div className="px-3 py-4 text-xs text-center text-muted-foreground">검색 결과 없음</div>
          )}
          {filtered.map(item => {
            const isAdded = addedIds.has(item.id);
            return (
              <div
                key={item.id}
                className={`flex items-center px-3 py-2 text-xs border-b last:border-0 ${isAdded ? "bg-green-50 dark:bg-green-950/20" : ""}`}
              >
                <button
                  type="button"
                  className="shrink-0 mr-1.5 p-0.5 rounded hover:bg-muted"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFavoriteMutation.mutate({ id: item.id, isFavorite: !item.isFavorite });
                  }}
                  data-testid={`button-fav-${item.id}`}
                >
                  <Star className={`h-3.5 w-3.5 ${item.isFavorite ? "fill-yellow-400 text-yellow-400" : "text-muted-foreground/40"}`} />
                </button>
                <button
                  type="button"
                  className="flex-1 text-left hover:bg-muted rounded px-1 py-0.5"
                  onClick={() => {
                    onSelect(item);
                    setAddedIds(prev => new Set(prev).add(item.id));
                  }}
                  data-testid={`option-item-${item.id}`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      {isAdded && <Check className="h-3 w-3 text-green-600 shrink-0" />}
                      <Badge variant="outline" className="text-[10px] px-1">{item.category1}</Badge>
                      {item.category2 && <Badge variant="secondary" className="text-[10px] px-1">{item.category2}</Badge>}
                      <span className="font-medium">{item.itemName}</span>
                    </div>
                    <div className="flex items-center gap-3 text-muted-foreground">
                      <span>원가 {fmtNum(item.cost)}</span>
                      <span>판매가 {fmtNum(item.salesPrice)}</span>
                    </div>
                  </div>
                  <div className="text-muted-foreground mt-0.5">
                    {item.itemCode} {item.spec && `· ${item.spec}`}
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
    </div>
  );
}

function ItemsTab({ quotation, items, onRefresh, isLocked, categoryDiscounts, onCategoryDiscountChange }: {
  quotation: Quotation;
  items: QuotationItem[];
  onRefresh: () => void;
  isLocked?: boolean;
  categoryDiscounts: Record<string, number>;
  onCategoryDiscountChange: (cat: string, val: number) => void;
}) {
  const { toast } = useToast();
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ quantity: 0, unitPrice: 0 });
  // USD 견적: 같은 표에 원화 기준가 → USD 단가 · USD 금액 칸이 붙는다. 네고는 국내와 같이 카테고리/전체 네고.
  const usd = quotation.currency === "USD";
  const [usdForm, setUsdForm] = useState({ unitPriceFx: "" });
  const colCount = usd ? 11 : 10;

  const { data: companySettings } = useQuery<any>({ queryKey: ["/api/company-settings"] });
  const categoryOrder: string[] = useMemo(() => {
    try { return JSON.parse(companySettings?.quotationCategoryOrder || "[]"); } catch { return []; }
  }, [companySettings?.quotationCategoryOrder]);

  const regularItems = useMemo(() => items.filter(i => !i.isAdjustment), [items]);

  // 섹션/품목 순서 = sortOrder 순서 (섹션은 첫 등장 순). 견적서 PDF/엑셀 출력과 같은 기준.
  // 회사 설정 카테고리 순서는 새 섹션이 처음 추가될 때 끼워 넣을 위치로만 쓴다.
  const sections = useMemo(() => {
    const sortedItems = [...regularItems].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const map = new Map<string, QuotationItem[]>();
    for (const item of sortedItems) {
      const cat = item.category1 || item.category2 || "기타";
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(item);
    }
    return Array.from(map.entries());
  }, [regularItems]);

  const reorderMut = useMutation({
    mutationFn: (ids: string[]) => apiRequest("POST", `/api/quotations/${quotation.id}/items/reorder`, { ids }),
    onSuccess: onRefresh,
    onError: (e: any) => toast({ title: "순서 변경 실패", description: e?.message, variant: "destructive" }),
  });

  const commitOrder = (secs: [string, QuotationItem[]][]) => {
    const adjustments = items.filter(i => i.isAdjustment).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    reorderMut.mutate([...secs.flatMap(([, its]) => its.map(i => i.id)), ...adjustments.map(i => i.id)]);
  };

  const swap = <T,>(arr: T[], i: number, j: number): T[] => {
    const next = [...arr];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  };

  const moveSection = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= sections.length) return;
    commitOrder(swap(sections, idx, j));
  };

  const moveItem = (cat: string, idx: number, dir: -1 | 1) => {
    commitOrder(sections.map(([c, its]) => {
      const j = idx + dir;
      if (c !== cat || j < 0 || j >= its.length) return [c, its] as [string, QuotationItem[]];
      return [c, swap(its, idx, j)] as [string, QuotationItem[]];
    }));
  };

  const nextSortOrder = items.reduce((m, i) => Math.max(m, (i.sortOrder ?? 0) + 1), 0);

  const addItemMut = useMutation({
    mutationFn: async (body: any) => (await apiRequest("POST", `/api/quotations/${quotation.id}/items`, body)).json() as Promise<QuotationItem>,
    onSuccess: (created) => {
      onRefresh();
      // 이 견적에 처음 생기는 섹션이면 회사 설정 카테고리 순서에 맞는 자리로 옮긴다
      const cat = created.category1 || created.category2 || "기타";
      if (created.isAdjustment || sections.some(([c]) => c === cat)) return;
      const rank = (c: string) => { const r = categoryOrder.indexOf(c); return r < 0 ? Infinity : r; };
      if (rank(cat) === Infinity) return;
      const insertAt = sections.findIndex(([c]) => rank(c) > rank(cat));
      if (insertAt < 0) return;
      const next = [...sections];
      next.splice(insertAt, 0, [cat, [created]]);
      commitOrder(next);
    },
    onError: () => toast({ title: "품목 추가 실패", variant: "destructive" }),
  });

  const updateItemMut = useMutation({
    mutationFn: ({ id, ...body }: any) => apiRequest("PATCH", `/api/quotation-items/${id}`, body),
    onSuccess: () => { onRefresh(); setEditingItemId(null); },
    onError: () => toast({ title: "수정 실패", variant: "destructive" }),
  });

  const deleteItemMut = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/quotation-items/${id}`),
    onSuccess: onRefresh,
    onError: () => toast({ title: "삭제 실패", variant: "destructive" }),
  });

  const handleAddItem = (masterItem: ItemMaster) => {
    addItemMut.mutate({
      itemCode: masterItem.itemCode,
      itemName: masterItem.itemName,
      spec: masterItem.spec || "",
      quantity: 1,
      costPrice: masterItem.cost || 0,
      unitPrice: masterItem.salesPrice || 0,
      category1: masterItem.category1 || "",
      category2: masterItem.category2 || "",
      sortOrder: nextSortOrder,
    });
  };

  const usdEditPayload = (item: QuotationItem) => {
    const body: Record<string, any> = { id: item.id, quantity: editForm.quantity };
    const fx = parseNum(usdForm.unitPriceFx);
    if (Math.abs(fx - num(item.unitPriceFx)) >= 0.005) body.unitPriceFx = fx;
    else if (editForm.unitPrice !== item.unitPrice) body.unitPrice = editForm.unitPrice;
    return body;
  };

  const subtotal = regularItems.reduce((s, i) => s + (i.amount || 0), 0);
  const totalCost = regularItems.reduce((s, i) => s + ((i.costPrice || 0) * i.quantity), 0);
  const overallMargin = subtotal > 0 && totalCost > 0 ? Math.round(((subtotal - totalCost) / subtotal) * 100) : 0;

  let globalIdx = 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        {!isLocked && <ItemSearchPopover onSelect={handleAddItem} disabled={addItemMut.isPending} />}
        <div className="text-xs text-muted-foreground flex items-center gap-1.5">
          {isLocked && <Lock className="h-3 w-3" />}
          {regularItems.length}개 품목 · 총 마진율: <MarginBadge rate={overallMargin} />
        </div>
      </div>

      <div className="border rounded-md overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[700px]">
            <thead className="bg-muted/50">
              <tr>
                <th className="px-2 py-1.5 text-left w-8">No</th>
                <th className="px-2 py-1.5 text-left w-28">품목코드</th>
                <th className="px-2 py-1.5 text-left w-40">품목명</th>
                <th className="px-2 py-1.5 text-left w-64">사양</th>
                <th className="px-2 py-1.5 text-right w-14">수량</th>
                <th className="px-2 py-1.5 text-right w-20">원가</th>
                <th className="px-2 py-1.5 text-right w-20">{usd ? "원화 기준가" : "판매단가"}</th>
                {usd && <th className="px-2 py-1.5 text-right w-20">단가($)</th>}
                <th className="px-2 py-1.5 text-right w-24">{usd ? "금액($)" : "금액"}</th>
                <th className="px-2 py-1.5 text-center w-14">마진</th>
                <th className="px-2 py-1.5 w-16"></th>
              </tr>
            </thead>
            <tbody>
              {sections.flatMap(([cat, catItems], secIdx) => {
                const catSubtotal = catItems.reduce((s, i) => s + (i.amount || 0), 0);
                const catSubtotalUsd = Math.round(catItems.reduce((s, i) => s + num(i.amountFx), 0) * 100) / 100;
                const catCostTotal = catItems.reduce((s, i) => s + ((i.costPrice || 0) * i.quantity), 0);
                const catProfit = catSubtotal - catCostTotal;
                const catMargin = catSubtotal > 0 && catCostTotal > 0
                  ? Math.round(((catSubtotal - catCostTotal) / catSubtotal) * 100) : 0;
                const negoPct = categoryDiscounts[cat] || 0;
                const negoAmt = negoPct > 0 ? Math.round(catSubtotal * negoPct / 100) : 0;
                const catAfterNego = catSubtotal - negoAmt;
                const catAfterProfit = catAfterNego - catCostTotal;
                const catAfterMargin = catAfterNego > 0 ? Math.round((catAfterProfit / catAfterNego) * 100) : 0;

                const rows = [];
                rows.push(
                  <tr key={`cat-header-${cat}`} className="bg-blue-50 dark:bg-blue-950/30">
                    <td colSpan={colCount} className="px-3 py-2">
                      {/* 1줄: 카테고리명 + 네고율 입력 */}
                      <div className="flex items-center justify-between mb-1.5">
                        <div className="flex items-center gap-1.5">
                          {!isLocked && sections.length > 1 && (
                            <div className="flex items-center">
                              <Button size="sm" variant="ghost" className="h-5 w-5 p-0" title="섹션 위로"
                                disabled={secIdx === 0 || reorderMut.isPending}
                                data-testid={`button-section-up-${cat}`}
                                onClick={() => moveSection(secIdx, -1)}>
                                <ChevronUp className="h-3.5 w-3.5" />
                              </Button>
                              <Button size="sm" variant="ghost" className="h-5 w-5 p-0" title="섹션 아래로"
                                disabled={secIdx === sections.length - 1 || reorderMut.isPending}
                                data-testid={`button-section-down-${cat}`}
                                onClick={() => moveSection(secIdx, 1)}>
                                <ChevronDown className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          )}
                          <span className="font-bold text-sm">{cat}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">네고</span>
                          {!isLocked ? (
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={negoPct || ""}
                              onChange={e => onCategoryDiscountChange(cat, parseFloat(e.target.value) || 0)}
                              placeholder="0"
                              className="w-14 h-6 text-xs text-center border rounded bg-white dark:bg-gray-900 px-1 font-medium"
                              data-testid={`input-cat-nego-${cat}`}
                            />
                          ) : (
                            <span className="text-xs font-medium">{negoPct || 0}</span>
                          )}
                          <span className="text-xs text-muted-foreground">%</span>
                        </div>
                      </div>
                      {/* 2줄: 원가 / 소계 / 이윤 / 마진 */}
                      <div className="flex items-center gap-4 text-xs">
                        <span className="text-muted-foreground">원가 <span className="font-medium text-foreground">{fmtNum(catCostTotal)}</span></span>
                        <span className="text-muted-foreground">│</span>
                        <span className="text-muted-foreground">소계 <span className="font-medium text-foreground">{usd ? `$ ${fmtUsd(catSubtotalUsd)}` : fmtNum(catSubtotal)}</span>{usd && <span className="text-[10px]"> (≈{fmtNum(catSubtotal)}원)</span>}</span>
                        <span className="text-muted-foreground">│</span>
                        <span className="text-muted-foreground">이윤 <span className={`font-medium ${catProfit >= 0 ? "text-blue-600 dark:text-blue-400" : "text-red-500"}`}>{fmtNum(catProfit)}</span></span>
                        <span className="text-muted-foreground">│</span>
                        <span className="text-muted-foreground">마진 <MarginBadge rate={catMargin} /></span>
                      </div>
                      {/* 3줄: 네고후 (네고율 있을 때만) */}
                      {negoPct > 0 && (
                        <div className="flex items-center gap-4 text-xs mt-1 pt-1 border-t border-blue-200/60 dark:border-blue-800/40">
                          <span className="text-muted-foreground text-[10px]">네고후</span>
                          <span className="text-muted-foreground">합계 <span className="font-medium text-orange-600 dark:text-orange-400">{usd ? `$ ${fmtUsd(Math.round(catSubtotalUsd * (100 - negoPct)) / 100)}` : fmtNum(catAfterNego)}</span></span>
                          <span className="text-muted-foreground">│</span>
                          <span className="text-muted-foreground">이윤 <span className={`font-medium ${catAfterProfit >= 0 ? "text-blue-600 dark:text-blue-400" : "text-red-500"}`}>{fmtNum(catAfterProfit)}</span></span>
                          <span className="text-muted-foreground">│</span>
                          <span className="text-muted-foreground">마진 <MarginBadge rate={catAfterMargin} /></span>
                        </div>
                      )}
                    </td>
                  </tr>
                );

                for (let itemIdx = 0; itemIdx < catItems.length; itemIdx++) {
                  const item = catItems[itemIdx];
                  globalIdx++;
                  const margin = usd
                    ? calcMarginRate(item.quantity ? Math.round((item.amount || 0) / item.quantity) : 0, item.costPrice || 0)
                    : calcMarginRate(item.unitPrice, item.costPrice || 0);
                  const isEditing = editingItemId === item.id;

                  rows.push(
                    <tr key={item.id} className="border-t hover:bg-muted/20" data-testid={`quotation-item-row-${item.id}`}>
                      <td className="px-2 py-1.5 w-8">{globalIdx}</td>
                      <td className="px-2 py-1.5 w-28 text-muted-foreground">{item.itemCode || "-"}</td>
                      <td className="px-2 py-1.5 w-40 font-medium break-words">{item.itemName}</td>
                      <td className="px-2 py-1.5 w-64 text-muted-foreground break-words leading-snug">{item.spec || "-"}</td>
                      {isEditing && !isLocked ? (
                        <>
                          <td className="px-1 py-1 w-14">
                            <Input
                              type="number"
                              value={editForm.quantity}
                              onChange={e => setEditForm(f => ({ ...f, quantity: parseInt(e.target.value) || 0 }))}
                              className="text-xs text-right w-12"
                              data-testid={`input-edit-qty-${item.id}`}
                            />
                          </td>
                          <td className="px-2 py-1.5 w-20 text-right text-muted-foreground">{fmtNum(item.costPrice)}</td>
                          <td className="px-1 py-1 w-20">
                            <Input
                              type="number"
                              value={editForm.unitPrice}
                              onChange={e => setEditForm(f => ({ ...f, unitPrice: parseInt(e.target.value) || 0 }))}
                              className="text-xs text-right"
                              data-testid={`input-edit-price-${item.id}`}
                            />
                          </td>
                          {usd && (
                            <>
                              <td className="px-1 py-1 w-20">
                                <Input
                                  value={usdForm.unitPriceFx}
                                  onChange={e => setUsdForm(f => ({ ...f, unitPriceFx: e.target.value }))}
                                  className="text-xs text-right"
                                  data-testid={`input-edit-price-usd-${item.id}`}
                                />
                              </td>
                            </>
                          )}
                          <td className="px-2 py-1.5 w-24 text-right">{usd ? "-" : fmtNum(editForm.quantity * editForm.unitPrice)}</td>
                          <td className="px-2 py-1.5 w-14 text-center">
                            {usd ? <span className="text-muted-foreground">-</span> : <MarginBadge rate={calcMarginRate(editForm.unitPrice, item.costPrice || 0)} />}
                          </td>
                          <td className="px-1 py-1 w-10">
                            <div className="flex gap-0.5">
                              <Button size="sm" variant="ghost" className="h-5 w-5 p-0"
                                data-testid={`button-confirm-edit-${item.id}`}
                                onClick={() => updateItemMut.mutate(usd ? usdEditPayload(item) : { id: item.id, quantity: editForm.quantity, unitPrice: editForm.unitPrice })}>
                                <Check className="h-3 w-3" />
                              </Button>
                              <Button size="sm" variant="ghost" className="h-5 w-5 p-0"
                                data-testid={`button-cancel-edit-${item.id}`}
                                onClick={() => setEditingItemId(null)}>
                                <X className="h-3 w-3" />
                              </Button>
                            </div>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="px-2 py-1.5 w-14 text-right">{fmtNum(item.quantity)}</td>
                          <td className="px-2 py-1.5 w-20 text-right text-muted-foreground">{fmtNum(item.costPrice)}</td>
                          <td className={`px-2 py-1.5 w-20 text-right ${usd ? "text-muted-foreground" : ""}`}>{fmtNum(item.unitPrice)}</td>
                          {usd && <td className="px-2 py-1.5 w-20 text-right">{fmtUsd(num(item.unitPriceFx))}</td>}
                          <td className="px-2 py-1.5 w-24 text-right font-medium">{usd ? fmtUsd(num(item.amountFx)) : fmtNum(item.amount)}</td>
                          <td className="px-2 py-1.5 w-14 text-center"><MarginBadge rate={margin} /></td>
                          <td className="px-1 py-1 w-16">
                            {!isLocked && (
                            <div className="flex gap-0.5">
                              <div className="flex flex-col">
                                <Button size="sm" variant="ghost" className="h-3 w-5 p-0" title="위로"
                                  disabled={itemIdx === 0 || reorderMut.isPending}
                                  data-testid={`button-item-up-${item.id}`}
                                  onClick={() => moveItem(cat, itemIdx, -1)}>
                                  <ChevronUp className="h-3 w-3" />
                                </Button>
                                <Button size="sm" variant="ghost" className="h-3 w-5 p-0" title="아래로"
                                  disabled={itemIdx === catItems.length - 1 || reorderMut.isPending}
                                  data-testid={`button-item-down-${item.id}`}
                                  onClick={() => moveItem(cat, itemIdx, 1)}>
                                  <ChevronDown className="h-3 w-3" />
                                </Button>
                              </div>
                              <Button size="sm" variant="ghost" className="h-5 w-5 p-0"
                                data-testid={`button-edit-item-${item.id}`}
                                onClick={() => {
                                  setEditingItemId(item.id);
                                  setEditForm({ quantity: item.quantity, unitPrice: item.unitPrice });
                                  setUsdForm({ unitPriceFx: num(item.unitPriceFx).toFixed(2) });
                                }}>
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button size="sm" variant="ghost" className="h-5 w-5 p-0 text-destructive"
                                data-testid={`button-delete-item-${item.id}`}
                                onClick={() => deleteItemMut.mutate(item.id)}>
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </div>
                            )}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                }

                return rows;
              })}
              {items.length === 0 && (
                <tr><td colSpan={colCount} className="px-2 py-8 text-center text-muted-foreground">품목을 추가하세요</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

const FALLBACK_NOTES = `[제외사항]
- 기술지원료
- 모니터, 키보드, 마우스, 배선 설치 및 배선
- 피더용 SMPS(24V 5A 이상), 조명용 SMPS(24V 2.5A 이상)

[기술지원]
- 현장 출장 1MD: 60만원 (8시간, 이동시간 제외, 숙식비 제외)
  대전 이남 80만원
- 원격 기술지원: 4시간 20만원`;

function PricingTab({ quotation, items, inquiryId, onRefresh, isLocked, categoryDiscounts, totalNegoType, totalNegoValue, onTotalNegoTypeChange, onTotalNegoValueChange, flushRef }: {
  quotation: Quotation;
  items: QuotationItem[];
  inquiryId: string;
  onRefresh: () => void;
  isLocked?: boolean;
  categoryDiscounts: Record<string, number>;
  totalNegoType: "pct" | "amt";
  totalNegoValue: number;
  onTotalNegoTypeChange: (v: "pct" | "amt") => void;
  onTotalNegoValueChange: (v: number) => void;
  flushRef: PricingFlushRef;
}) {
  const { data: companySettings } = useQuery<CompanySettings>({
    queryKey: ["/api/company-settings"],
  });

  // USD 견적: 같은 화면을 쓰되 금액·네고·절사는 USD(센트)로 계산하고 부가세 없음. 원가·마진은 기준환율 원화 환산으로 비교.
  const usd = quotation.currency === "USD";
  const baseRate = num(quotation.baseRate);
  const rnd = (n: number) => usd ? Math.round(n * 100) / 100 : Math.round(n);
  const amt = (i: QuotationItem) => usd ? num(i.amountFx) : (i.amount || 0);
  const money = (n: number) => usd ? `$ ${fmtUsd(n)}` : `${fmtNum(n)}원`;
  const toKrw = (n: number) => usd ? Math.round(n * baseRate) : n;
  // USD 금액 옆 원화 환산 (기준환율)
  const krwOf = (n: number) => usd && baseRate > 0 ? <span className="text-xs text-muted-foreground font-normal ml-1.5">({fmtNum(toKrw(n))}원)</span> : null;
  const parsePrice = (v: string) => usd ? (parseFloat(v) || 0) : parseInt(v);

  const notesTemplate = usd ? companySettings?.quotationNotesTemplateEn : companySettings?.quotationNotesTemplate;
  const defaultNotes = notesTemplate || (usd ? DEFAULT_NOTES_EN : FALLBACK_NOTES);

  const { toast } = useToast();
  const [notes, setNotes] = useState(quotation.notes || defaultNotes);
  const [notesInitialized, setNotesInitialized] = useState(!!quotation.notes);

  useEffect(() => {
    if (!notesInitialized && !quotation.notes && notesTemplate) {
      setNotes(notesTemplate);
      setNotesInitialized(true);
    }
  }, [notesTemplate, quotation.notes, notesInitialized]);

  const [newAdj, setNewAdj] = useState({ itemName: "", spec: "", quantity: 1, costPrice: 0, unitPrice: 0 });
  const [editingAdjId, setEditingAdjId] = useState<string | null>(null);
  const [editAdjForm, setEditAdjForm] = useState({ itemName: "", spec: "", quantity: 1, costPrice: 0, unitPrice: 0 });
  const [discountType, setDiscountType] = useState<string>("amount");
  const [discountValue, setDiscountValue] = useState(quotation.discountValue || 0);
  const [discountTruncUnit, setDiscountTruncUnit] = useState<string>(
    usd && quotation.discountValueFx == null ? "10" : (quotation.discountTruncUnit || "none"),
  );
  const [deliveryDays, setDeliveryDays] = useState<number | null>(quotation.deliveryDays ?? null);
  const [deliveryAutoCalculated, setDeliveryAutoCalculated] = useState(!quotation.deliveryDays);

  const { data: purchaseItemsData } = useQuery<any[]>({ queryKey: ["/api/purchase-items"] });

  const regularItems = useMemo(() => items.filter(i => !i.isAdjustment), [items]);
  const adjustmentItems = useMemo(() => items.filter(i => i.isAdjustment), [items]);

  const totalCost = items.reduce((s, i) => s + ((i.costPrice || 0) * i.quantity), 0);

  // 금액은 서버 출력(PDF·Excel·이메일·OneDrive·반영)과 같은 공용 계산(shared/quotation-totals)을 쓴다.
  // 작성중이면 화면의 네고·절사 입력으로, 발송/수주(잠금)면 발송 때 확정된 스냅샷으로 계산된다.
  // 옛 견적의 할인율(%)·할인 금액은 parseStoredNego가 전체 네고 입력으로 읽어 온다.
  const nego: QuoteNego = useMemo(() => ({
    categoryDiscounts, totalNegoType, totalNegoValue, truncUnit: parseTruncUnit(discountTruncUnit),
  }), [categoryDiscounts, totalNegoType, totalNegoValue, discountTruncUnit]);
  const totals = useMemo(() => computeQuoteTotals(quotation, items, nego), [quotation, items, nego]);
  const { adjTotal, supplyAmount, categoryNegoTotal, totalNegoAmt, afterDiscount, actualDiscount, tax, total } = totals;

  // DB에 저장된 값으로 계산한 금액 = 지금 PDF·Excel을 뽑으면 나갈 금액. 화면과 다르면 아직 저장 안 한 변경이 있는 것.
  const savedTotals = useMemo(() => computeQuoteTotals(quotation, items), [quotation, items]);
  const amountsUnsaved = !isLocked && (
    savedTotals.afterDiscount !== totals.afterDiscount ||
    savedTotals.discountBeforeTrunc !== totals.discountBeforeTrunc ||
    savedTotals.truncUnit !== totals.truncUnit
  );

  const autoDeliveryDays = useMemo(() => {
    if (!purchaseItemsData || regularItems.length === 0) return 0;
    const itemCodes = regularItems.map(i => i.itemCode).filter(Boolean);
    if (itemCodes.length === 0) return 0;
    let maxDays = 0;
    for (const code of itemCodes) {
      const pi = purchaseItemsData.find((p: any) => p.itemCode === code);
      if (pi?.leadTimeDays && pi.leadTimeDays > maxDays) maxDays = pi.leadTimeDays;
    }
    return maxDays;
  }, [purchaseItemsData, regularItems]);

  useEffect(() => {
    if (deliveryAutoCalculated && autoDeliveryDays > 0) {
      setDeliveryDays(autoDeliveryDays);
    }
  }, [autoDeliveryDays, deliveryAutoCalculated]);


  const addAdjMut = useMutation({
    mutationFn: (body: any) => apiRequest("POST", `/api/quotations/${quotation.id}/items`, body),
    onSuccess: () => {
      onRefresh();
      setNewAdj({ itemName: "", spec: "", quantity: 1, costPrice: 0, unitPrice: 0 });
    },
    onError: () => toast({ title: "추가 항목 추가 실패", variant: "destructive" }),
  });

  const updateAdjMut = useMutation({
    mutationFn: ({ id, ...body }: any) => apiRequest("PATCH", `/api/quotation-items/${id}`, body),
    onSuccess: () => { onRefresh(); setEditingAdjId(null); },
    onError: () => toast({ title: "수정 실패", variant: "destructive" }),
  });

  const deleteAdjMut = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/quotation-items/${id}`),
    onSuccess: onRefresh,
    onError: () => toast({ title: "삭제 실패", variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: (body: any) => apiRequest("PATCH", `/api/quotations/${quotation.id}`, body),
    onSuccess: () => {
      onRefresh();
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
      toast({ title: "저장되었습니다" });
    },
    onError: () => toast({ title: "저장 실패", variant: "destructive" }),
  });

  // 금액에 영향을 주는 저장값: 네고 입력(섹션·전체) + 절사 단위 + 그 결과인 할인액 스냅샷.
  // USD 견적의 discountValue는 원화 환산액 (인콰이어리 판매가·프로젝트 전환용)
  const pricingPayload = () => {
    const snap = quoteDiscountSnapshot(quotation, items, nego);
    return {
      discountType: snap.discountType,
      discountValue: snap.discountValue,
      ...(usd ? { discountValueFx: snap.discountValueFx } : {}),
      discountTruncUnit,
      categoryDiscounts: serializeNego(nego),
      adjustmentAmount: snap.adjustmentAmount,
    };
  };

  const handleSave = () => {
    updateMut.mutate({
      notes,
      ...pricingPayload(),
      deliveryDays: deliveryDays || null,
    });
  };

  // 출력 버튼(PDF·Excel·OneDrive·이메일·반영·묶음 발송)이 누르기 직전에 부른다.
  // 화면 금액이 저장된 금액과 다르면 네고·절사만 먼저 저장해, 화면에 보이는 금액 그대로 나가게 한다.
  useEffect(() => {
    flushRef.current = () => {
      if (!amountsUnsaved) return null;
      return apiRequest("PATCH", `/api/quotations/${quotation.id}`, pricingPayload()).then(async () => {
        await queryClient.invalidateQueries({ queryKey: ["/api/quotations", quotation.id] });
        queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
        toast({ title: "변경한 네고·절사를 저장했습니다" });
      });
    };
    return () => { flushRef.current = null; };
  });

  const handleAddAdj = () => {
    if (!newAdj.itemName.trim()) {
      toast({ title: "품목명을 입력하세요", variant: "destructive" });
      return;
    }
    addAdjMut.mutate({
      itemName: newAdj.itemName,
      spec: newAdj.spec,
      quantity: newAdj.quantity,
      costPrice: newAdj.costPrice,
      ...(usd ? { unitPrice: 0, unitPriceFx: newAdj.unitPrice } : { unitPrice: newAdj.unitPrice }),
      category1: "추가",
      category2: "",
      sortOrder: items.reduce((m, i) => Math.max(m, (i.sortOrder ?? 0) + 1), 0),
      isAdjustment: true,
    });
  };

  return (
    <div className="space-y-4">
      <div className="border rounded-md overflow-hidden">
        <div className="bg-muted/50 px-3 py-2 text-xs font-semibold flex items-center justify-between">
          <span>추가/할인 항목</span>
          <span className="text-muted-foreground font-normal">{adjustmentItems.length}개 · 단가에 음수 입력 시 할인</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[600px]">
            <thead className="bg-muted/30">
              <tr>
                <th className="px-2 py-1.5 text-left">품목명</th>
                <th className="px-2 py-1.5 text-left w-24">사양</th>
                <th className="px-2 py-1.5 text-right w-14">수량</th>
                <th className="px-2 py-1.5 text-right w-20">원가</th>
                <th className="px-2 py-1.5 text-right w-20">{usd ? "단가($)" : "단가"}</th>
                <th className="px-2 py-1.5 text-right w-24">{usd ? "금액($)" : "금액"}</th>
                <th className="px-2 py-1.5 text-center w-14">마진</th>
                <th className="px-2 py-1.5 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {adjustmentItems.map(item => {
                const margin = calcMarginRate(usd ? (item.quantity ? Math.round((item.amount || 0) / item.quantity) : 0) : item.unitPrice, item.costPrice || 0);
                const isEditing = editingAdjId === item.id;
                return (
                  <tr key={item.id} className="border-t hover:bg-muted/20" data-testid={`adj-item-row-${item.id}`}>
                    {isEditing && !isLocked ? (
                      <>
                        <td className="px-1 py-1">
                          <Input value={editAdjForm.itemName} onChange={e => setEditAdjForm(f => ({ ...f, itemName: e.target.value }))} className="text-xs h-7" data-testid={`input-edit-adj-name-${item.id}`} />
                        </td>
                        <td className="px-1 py-1 w-24">
                          <Input value={editAdjForm.spec} onChange={e => setEditAdjForm(f => ({ ...f, spec: e.target.value }))} className="text-xs h-7" data-testid={`input-edit-adj-spec-${item.id}`} />
                        </td>
                        <td className="px-1 py-1 w-14">
                          <Input type="number" value={editAdjForm.quantity} onChange={e => setEditAdjForm(f => ({ ...f, quantity: parseInt(e.target.value) || 0 }))} className="text-xs text-right h-7 w-12" data-testid={`input-edit-adj-qty-${item.id}`} />
                        </td>
                        <td className="px-1 py-1 w-20">
                          <Input type="number" value={editAdjForm.costPrice} onChange={e => setEditAdjForm(f => ({ ...f, costPrice: parseInt(e.target.value) || 0 }))} className="text-xs text-right h-7" data-testid={`input-edit-adj-cost-${item.id}`} />
                        </td>
                        <td className="px-1 py-1 w-20">
                          <Input type="number" value={editAdjForm.unitPrice} onChange={e => setEditAdjForm(f => ({ ...f, unitPrice: e.target.value === "" || e.target.value === "-" ? 0 : parsePrice(e.target.value) }))} className="text-xs text-right h-7" data-testid={`input-edit-adj-price-${item.id}`} />
                        </td>
                        <td className="px-2 py-1.5 w-24 text-right">{usd ? fmtUsd(editAdjForm.quantity * editAdjForm.unitPrice) : fmtNum(editAdjForm.quantity * editAdjForm.unitPrice)}</td>
                        <td className="px-2 py-1.5 w-14 text-center"><MarginBadge rate={calcMarginRate(toKrw(editAdjForm.unitPrice), editAdjForm.costPrice)} /></td>
                        <td className="px-1 py-1 w-10">
                          <div className="flex gap-0.5">
                            <Button size="sm" variant="ghost" className="h-5 w-5 p-0" data-testid={`button-confirm-edit-adj-${item.id}`}
                              onClick={() => updateAdjMut.mutate({ id: item.id, itemName: editAdjForm.itemName, spec: editAdjForm.spec, quantity: editAdjForm.quantity, costPrice: editAdjForm.costPrice, ...(usd ? { unitPriceFx: editAdjForm.unitPrice } : { unitPrice: editAdjForm.unitPrice }) })}>
                              <Check className="h-3 w-3" />
                            </Button>
                            <Button size="sm" variant="ghost" className="h-5 w-5 p-0" data-testid={`button-cancel-edit-adj-${item.id}`}
                              onClick={() => setEditingAdjId(null)}>
                              <X className="h-3 w-3" />
                            </Button>
                          </div>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="px-2 py-1.5 font-medium">{item.itemName}</td>
                        <td className="px-2 py-1.5 w-24 text-muted-foreground">{item.spec || "-"}</td>
                        <td className="px-2 py-1.5 w-14 text-right">{fmtNum(item.quantity)}</td>
                        <td className="px-2 py-1.5 w-20 text-right text-muted-foreground">{fmtNum(item.costPrice)}</td>
                        <td className="px-2 py-1.5 w-20 text-right">{usd ? fmtUsd(num(item.unitPriceFx)) : fmtNum(item.unitPrice)}</td>
                        <td className="px-2 py-1.5 w-24 text-right font-medium">{usd ? fmtUsd(num(item.amountFx)) : fmtNum(item.amount)}</td>
                        <td className="px-2 py-1.5 w-14 text-center"><MarginBadge rate={margin} /></td>
                        <td className="px-1 py-1 w-10">
                          {!isLocked && (
                          <div className="flex gap-0.5">
                            <Button size="sm" variant="ghost" className="h-5 w-5 p-0" data-testid={`button-edit-adj-${item.id}`}
                              onClick={() => { setEditingAdjId(item.id); setEditAdjForm({ itemName: item.itemName, spec: item.spec || "", quantity: item.quantity, costPrice: item.costPrice || 0, unitPrice: usd ? num(item.unitPriceFx) : item.unitPrice }); }}>
                              <Pencil className="h-3 w-3" />
                            </Button>
                            <Button size="sm" variant="ghost" className="h-5 w-5 p-0 text-destructive" data-testid={`button-delete-adj-${item.id}`}
                              onClick={() => deleteAdjMut.mutate(item.id)}>
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
              {!isLocked && (
              <tr className="border-t bg-muted/10">
                <td className="px-1 py-1">
                  <Input value={newAdj.itemName} onChange={e => setNewAdj(f => ({ ...f, itemName: e.target.value }))} placeholder="품목명" className="text-xs h-7" data-testid="input-new-adj-name" />
                </td>
                <td className="px-1 py-1 w-24">
                  <Input value={newAdj.spec} onChange={e => setNewAdj(f => ({ ...f, spec: e.target.value }))} placeholder="사양" className="text-xs h-7" data-testid="input-new-adj-spec" />
                </td>
                <td className="px-1 py-1 w-14">
                  <Input type="number" value={newAdj.quantity} onChange={e => setNewAdj(f => ({ ...f, quantity: parseInt(e.target.value) || 0 }))} className="text-xs text-right h-7 w-12" data-testid="input-new-adj-qty" />
                </td>
                <td className="px-1 py-1 w-20">
                  <Input type="number" value={newAdj.costPrice || ""} onChange={e => setNewAdj(f => ({ ...f, costPrice: parseInt(e.target.value) || 0 }))} placeholder="원가" className="text-xs text-right h-7" data-testid="input-new-adj-cost" />
                </td>
                <td className="px-1 py-1 w-20">
                  <Input type="number" value={newAdj.unitPrice || ""} onChange={e => setNewAdj(f => ({ ...f, unitPrice: e.target.value === "" || e.target.value === "-" ? 0 : parsePrice(e.target.value) }))} placeholder={usd ? "단가$ (음수=할인)" : "단가 (음수=할인)"} className="text-xs text-right h-7" data-testid="input-new-adj-price" />
                </td>
                <td className="px-2 py-1.5 w-24 text-right text-muted-foreground">{usd ? fmtUsd(newAdj.quantity * newAdj.unitPrice) : fmtNum(newAdj.quantity * newAdj.unitPrice)}</td>
                <td className="px-2 py-1.5 w-14"></td>
                <td className="px-1 py-1 w-10">
                  <Button size="sm" variant="ghost" className="h-5 w-5 p-0" onClick={handleAddAdj} disabled={addAdjMut.isPending} data-testid="button-add-adj">
                    <Plus className="h-3 w-3" />
                  </Button>
                </td>
              </tr>
              )}
              {adjustmentItems.length > 0 && (
                <tr className="border-t bg-muted/30">
                  <td colSpan={5} className="px-2 py-1.5 text-right font-semibold">추가 항목 소계</td>
                  <td className="px-2 py-1.5 w-24 text-right font-semibold">{money(adjTotal)}</td>
                  <td colSpan={2}></td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-muted/20 rounded-lg p-4 space-y-3">
        {usd && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground border-b pb-2" data-testid="text-pricing-rates">
            <span>기준환율 <span className="font-medium text-foreground">{baseRate ? baseRate.toLocaleString("ko-KR") : "-"}원</span></span>
            <span>적용환율 <span className="font-medium text-foreground">{num(quotation.appliedRate) ? num(quotation.appliedRate).toLocaleString("ko-KR", { maximumFractionDigits: 2 }) : "-"}원</span> (안전율 {num(quotation.safetyMargin)}%)</span>
            <span className="ml-auto">괄호 안 원화 = 기준환율 환산</span>
          </div>
        )}
        <div className="text-sm space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-medium">공급가액 (품목{adjTotal !== 0 ? "+추가" : ""} 합계)</span>
            <span className="font-medium">{money(supplyAmount)}{krwOf(supplyAmount)}</span>
          </div>
          <div className="flex items-center gap-3 text-xs text-muted-foreground pl-2">
            {usd && <span>원화 환산 {fmtNum(toKrw(supplyAmount))}</span>}
            <span>원가 {fmtNum(totalCost)}원</span>
            <span>마진 {fmtNum(toKrw(supplyAmount) - totalCost)}원</span>
            <span>마진율 {supplyAmount > 0 ? (((toKrw(supplyAmount) - totalCost) / toKrw(supplyAmount)) * 100).toFixed(1) : "0.0"}%</span>
          </div>
        </div>

        {/* 카테고리 네고 — 편집 or 읽기전용 표시 */}
        {(categoryNegoTotal > 0 || !isLocked) && (
        <div className="border-t pt-3 space-y-2">
          {categoryNegoTotal > 0 && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-sm text-foreground">카테고리 네고</span>
              <span className="text-red-500 font-medium">-{money(categoryNegoTotal)}{krwOf(categoryNegoTotal)}</span>
              <span className="text-[10px]">({supplyAmount > 0 ? ((categoryNegoTotal / supplyAmount) * 100).toFixed(1) : "0"}%)</span>
            </div>
          )}
        </div>
        )}

        {/* 전체 네고 */}
        {isLocked ? (
          totalNegoAmt > 0 && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-sm text-foreground">전체 네고</span>
              <span className="text-red-500 font-medium">-{money(totalNegoAmt)}{krwOf(totalNegoAmt)}</span>
              {totalNegoType === "pct"
                ? <span className="text-[10px]">({totalNegoValue}%)</span>
                : <span className="text-[10px]">(금액)</span>
              }
            </div>
          )
        ) : (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium">전체 네고</span>
            {/* % / 금액 토글 */}
            <div className="flex border rounded overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => onTotalNegoTypeChange("pct")}
                className={`px-2 py-1 ${totalNegoType === "pct" ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}
              >%</button>
              <button
                type="button"
                onClick={() => onTotalNegoTypeChange("amt")}
                className={`px-2 py-1 ${totalNegoType === "amt" ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}
              >금액</button>
            </div>
            <input
              type="number"
              min={0}
              value={totalNegoValue || ""}
              onChange={e => onTotalNegoValueChange(parseFloat(e.target.value) || 0)}
              placeholder="0"
              className="w-24 h-7 text-xs text-right border rounded px-2"
            />
            <span className="text-xs text-muted-foreground">{totalNegoType === "pct" ? "%" : usd ? "$" : "원"}</span>
            {totalNegoAmt > 0 && (
              <span className="text-xs text-red-500 font-medium">→ -{money(totalNegoAmt)}{krwOf(totalNegoAmt)}</span>
            )}
          </div>
        )}

        {!isLocked && (
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium">절사</label>
          <Select value={discountTruncUnit} onValueChange={setDiscountTruncUnit}>
            <SelectTrigger className="w-28 h-7 text-xs" data-testid="select-discount-trunc-unit">
              <SelectValue />
            </SelectTrigger>
            {usd ? (
            <SelectContent>
              <SelectItem value="none">절사 없음</SelectItem>
              <SelectItem value="1">$1 절사</SelectItem>
              <SelectItem value="10">$10 절사</SelectItem>
              <SelectItem value="100">$100 절사</SelectItem>
              <SelectItem value="1000">$1,000 절사</SelectItem>
            </SelectContent>
            ) : (
            <SelectContent>
              <SelectItem value="none">절사 없음</SelectItem>
              <SelectItem value="1000">천원 절사</SelectItem>
              <SelectItem value="10000">만원 절사</SelectItem>
              <SelectItem value="100000">십만원 절사</SelectItem>
              <SelectItem value="1000000">백만원 절사</SelectItem>
            </SelectContent>
            )}
          </Select>
        </div>
        )}

        {/* 할인 표시 — 작성중: 네고·절사로 계산한 할인 / 발송·수주: 발송 때 확정된 할인 */}
        {actualDiscount > 0 && (
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">할인</span>
            <span className="text-red-500">-{money(actualDiscount)} ({supplyAmount > 0 ? ((actualDiscount / supplyAmount) * 100).toFixed(1) : "0"}%){krwOf(actualDiscount)}</span>
          </div>
        )}

        {/* 잠긴 견적인데 발송 때 나간 금액이 네고 설정으로 계산한 금액과 다른 경우 (낡은 할인액으로 발송된 견적) */}
        {totals.frozen && totals.liveAfterDiscount !== afterDiscount && (
          <div className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-md px-3 py-2" data-testid="text-frozen-mismatch">
            발송된 견적서의 최종 공급가액은 {money(afterDiscount)}입니다. 위 네고·절사 설정대로 계산하면 {money(totals.liveAfterDiscount)}이라 서로 다릅니다. 고치려면 복사본을 만들어 다시 보내세요.
          </div>
        )}

        {actualDiscount > 0 && (
          <div className="bg-primary/10 rounded-md px-3 py-2 -mx-1 space-y-1">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold">최종 공급가액</span>
              <span className="font-semibold">{money(afterDiscount)}{krwOf(afterDiscount)}</span>
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground pl-2">
              <span>마진 {fmtNum(toKrw(afterDiscount) - totalCost)}원</span>
              <span>마진율 {afterDiscount > 0 ? (((toKrw(afterDiscount) - totalCost) / toKrw(afterDiscount)) * 100).toFixed(1) : "0.0"}%</span>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-sm border-t pt-2">
          <span>{usd ? "부가세 (수출 영세율)" : "부가세 (10%)"}</span>
          <span>{usd ? "$ -" : `${fmtNum(tax)}원`}</span>
        </div>
        <div className="flex items-center justify-between border-t pt-3">
          <span className="font-bold text-base">{usd ? "전체 금액 (USD)" : "전체 금액"}</span>
          <span className="font-bold text-xl" data-testid="text-quote-total">{money(total)}{krwOf(total)}</span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">납기</span>
        {isLocked ? (
          <span className="text-xs font-medium">{deliveryDays ?? "-"}</span>
        ) : (
          <Input
            type="number"
            value={deliveryDays ?? ""}
            onChange={e => {
              const v = e.target.value === "" ? null : parseInt(e.target.value) || 0;
              setDeliveryDays(v);
              setDeliveryAutoCalculated(false);
            }}
            className="h-7 text-xs w-16"
            placeholder="일"
            data-testid="input-delivery-days"
          />
        )}
        <span className="text-xs text-muted-foreground">일</span>
        {!isLocked && deliveryAutoCalculated && autoDeliveryDays > 0 && (
          <span className="text-xs text-muted-foreground">(자동)</span>
        )}
        {!isLocked && deliveryAutoCalculated && autoDeliveryDays === 0 && (
          <span className="text-xs text-muted-foreground">(리드타임 정보 없음)</span>
        )}
        {!isLocked && !deliveryAutoCalculated && autoDeliveryDays > 0 && (
          <button
            className="text-xs text-blue-500 hover:underline"
            onClick={() => { setDeliveryDays(autoDeliveryDays); setDeliveryAutoCalculated(true); }}
            data-testid="button-reset-delivery"
          >
            자동({autoDeliveryDays}일)으로 복원
          </button>
        )}
      </div>

      <div>
        <label className="text-sm font-medium mb-1 block">비고</label>
        {isLocked ? (
          <div className="text-xs whitespace-pre-wrap bg-muted/20 rounded-md p-3 border" data-testid="text-quotation-notes">
            {notes || <span className="text-muted-foreground">없음</span>}
          </div>
        ) : (
          <>
          <div className="flex items-center justify-between mb-1">
            <div />
            <button
              type="button"
              className="text-xs text-blue-500 hover:underline"
              onClick={() => setNotes(defaultNotes)}
              data-testid="button-load-default-notes"
            >
              기본 메모 불러오기
            </button>
          </div>
          <Textarea
            value={notes}
            onChange={e => setNotes(e.target.value)}
            rows={9}
            className="text-xs"
            placeholder="견적서 비고 사항..."
            data-testid="input-quotation-notes"
          />
          </>
        )}
      </div>

      {!isLocked && (
      <Button onClick={handleSave} disabled={updateMut.isPending} data-testid="button-save-pricing">
        {updateMut.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Check className="h-4 w-4 mr-1" />}
        저장
      </Button>
      )}
    </div>
  );
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().split("T")[0];
}

function QuotationHeaderBar({ quotation, items, inquiry, inquiryId, isLocked, flushRef }: {
  quotation: Quotation;
  items: QuotationItem[];
  inquiry: Inquiry;
  inquiryId: string;
  isLocked?: boolean;
  flushRef: PricingFlushRef;
}) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const [quoteDate, setQuoteDate] = useState(quotation.quoteDate);
  const [status, setStatus] = useState(quotation.status || "draft");
  const [quoteName, setQuoteName] = useState(quotation.quoteName || "");
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailTo, setEmailTo] = useState(inquiry.snapshotEmail || "");
  const [emailCc, setEmailCc] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [sending, setSending] = useState(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState("");
  const [syncing, setSyncing] = useState(false);

  const updateMut = useMutation({
    mutationFn: (body: any) => apiRequest("PATCH", `/api/quotations/${quotation.id}`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/quotations", quotation.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
      toast({ title: "저장되었습니다" });
    },
    onError: () => toast({ title: "저장 실패", variant: "destructive" }),
  });

  // 화면의 네고·절사에 아직 저장 안 한 변경이 있으면 먼저 저장한다 (없으면 바로 통과). 실패하면 false.
  // 출력물과 발송 확정 금액은 DB에 저장된 값으로 만들어지므로, 화면 금액과 어긋나지 않게 하기 위함.
  const flushPricing = async (): Promise<boolean> => {
    try {
      await (flushRef.current?.() ?? null);
      return true;
    } catch (e: any) {
      toast({ title: "가격 저장 실패", description: e.message, variant: "destructive" });
      return false;
    }
  };

  // 새 창으로 여는 출력(PDF·Excel). 저장할 변경이 없으면 바로 열고(팝업 차단 방지), 있으면 저장한 뒤 연다.
  const openOutput = (url: string) => {
    const pending = flushRef.current?.() ?? null;
    if (!pending) {
      window.open(url, "_blank");
      return;
    }
    pending
      .then(() => {
        if (!window.open(url, "_blank")) {
          toast({ title: "변경한 금액을 저장했습니다", description: "브라우저가 새 창을 막았습니다. 버튼을 한 번 더 눌러주세요." });
        }
      })
      .catch((e: any) => toast({ title: "가격 저장 실패", description: e.message, variant: "destructive" }));
  };

  const handleSaveHeader = async () => {
    if (!(await flushPricing())) return;
    updateMut.mutate({
      quoteDate,
      validUntil: addDays(quoteDate, 30),
      status,
      quoteName: quoteName || null,
    });
  };

  const handleSaveQuoteName = () => {
    updateMut.mutate({ quoteName: quoteName || null });
  };

  const handleExport = async () => {
    if (!(await flushPricing())) return;
    setExporting(true);
    try {
      const res = await apiRequest("POST", `/api/quotations/${quotation.id}/export`);
      const result = await res.json();
      toast({ title: "견적서 내보내기 완료", description: result.message });
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "files"] });
    } catch (e: any) {
      toast({ title: "내보내기 실패", description: e.message, variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  const openEmailDialog = async () => {
    if (!(await flushPricing())) return;
    let latestEmail = inquiry.snapshotEmail || "";
    let latestCompanyName = inquiry.snapshotCompanyName || "고객";
    let latestContactName = inquiry.snapshotContactName || "";
    let latestProductInfo = inquiry.productInfo || "";
    try {
      const inqRes = await fetch(`/api/inquiries/${inquiryId}`);
      if (inqRes.ok) {
        const latestInquiry = await inqRes.json();
        latestEmail = latestInquiry.snapshotEmail || latestEmail;
        latestCompanyName = latestInquiry.snapshotCompanyName || latestCompanyName;
        latestContactName = latestInquiry.snapshotContactName || latestContactName;
        latestProductInfo = latestInquiry.productInfo || latestProductInfo;
      }
    } catch {}
    setEmailTo(latestEmail);
    if (quotation.currency === "USD") {
      try {
        const settingsRes = await fetch("/api/company-settings");
        if (settingsRes.ok) setEmailCc((await settingsRes.json()).autoCc || "");
      } catch {}
      setEmailSubject(`[AIM company] Quotation ${quotation.quoteNumber}${quotation.quoteName ? ` - ${quotation.quoteName}` : ""}`);
      setEmailBody(`Dear ${latestContactName || latestCompanyName},\n\nThank you for your inquiry.\nPlease find attached our quotation ${quotation.quoteNumber}.\n\nIf you have any questions, please feel free to contact us.\n\nBest regards,\nAIM company`);
      setPdfPreviewUrl(`/api/quotations/${quotation.id}/download/pdf?inline=1&t=${Date.now()}`);
      setEmailOpen(true);
      return;
    }
    setEmailSubject(`[에이아이엠-견적서] ${quotation.quoteNumber}`);
    const defaultBody = `안녕하세요, ${latestCompanyName}님.\n\n요청하신 견적서를 첨부드립니다.\n\n견적번호: ${quotation.quoteNumber}\n\n검토 후 궁금하신 사항이 있으시면 언제든 연락 주시기 바랍니다.\n\n감사합니다.`;
    try {
      const settingsRes = await fetch("/api/company-settings");
      if (settingsRes.ok) {
        const settings = await settingsRes.json();
        setEmailCc(settings.autoCc || "");
        if (settings.emailTemplate) {
          const body = settings.emailTemplate
            .replace(/\{고객명\}/g, latestCompanyName)
            .replace(/\{이름\}/g, latestContactName)
            .replace(/\{견적번호\}/g, quotation.quoteNumber)
            .replace(/\{견적이름\}/g, latestProductInfo);
          setEmailBody(body);
        } else {
          setEmailBody(defaultBody);
        }
      } else {
        setEmailBody(defaultBody);
      }
    } catch {
      setEmailBody(defaultBody);
    }
    const previewUrl = `/api/quotations/${quotation.id}/download/pdf?inline=1&t=${Date.now()}`;
    setPdfPreviewUrl(previewUrl);
    setEmailOpen(true);
  };

  const handleSendEmail = async () => {
    if (!emailTo) {
      toast({ title: "수신자 이메일을 입력해주세요", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const res = await apiRequest("POST", `/api/quotations/${quotation.id}/send-email`, {
        to: emailTo,
        subject: emailSubject,
        body: emailBody,
        cc: emailCc || undefined,
      });
      const result = await res.json();
      toast({ title: "이메일 전송 완료", description: result.message });
      setEmailOpen(false);
      queryClient.invalidateQueries({ queryKey: ["/api/quotations", quotation.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries"] });
    } catch (e: any) {
      toast({ title: "이메일 전송 실패", description: e.message, variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  const handleSyncToInquiry = async () => {
    if (!(await flushPricing())) return;
    setSyncing(true);
    try {
      const res = await apiRequest("POST", `/api/quotations/${quotation.id}/sync-to-inquiry`);
      const result = await res.json();
      toast({ title: "인콰이어리 반영 완료", description: `판매가: ${result.totalSales?.toLocaleString()}원` });
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId] });
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries"] });
    } catch (e: any) {
      toast({ title: "반영 실패", description: e.message, variant: "destructive" });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <>
    <Dialog open={emailOpen} onOpenChange={setEmailOpen}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>견적서 이메일 전송</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-3">
            {!inquiry.snapshotEmail && (
              <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-md p-2">
                <p className="text-xs text-amber-700 dark:text-amber-400">고객 이메일이 등록되어 있지 않습니다. 입력하시면 고객정보에 자동 저장됩니다.</p>
              </div>
            )}
            <div className="space-y-1">
              <Label className="text-xs">수신자 이메일</Label>
              <Input
                value={emailTo}
                onChange={e => setEmailTo(e.target.value)}
                placeholder="customer@example.com"
                className="text-sm"
                autoFocus={!inquiry.snapshotEmail}
                data-testid="input-email-to"
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs">CC</Label>
                {inquiry.customerId && (
                  <ContactCcPicker
                    customerId={inquiry.customerId}
                    currentEmail={emailTo}
                    onSelect={(email) => {
                      const current = emailCc ? emailCc.split(",").map(e => e.trim()).filter(Boolean) : [];
                      if (!current.includes(email)) {
                        setEmailCc([...current, email].join(", "));
                      }
                    }}
                  />
                )}
              </div>
              <Input
                value={emailCc}
                onChange={e => setEmailCc(e.target.value)}
                placeholder="cc@example.com (쉼표로 구분)"
                className="text-sm"
                data-testid="input-email-cc"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">제목</Label>
              <Input
                value={emailSubject}
                onChange={e => setEmailSubject(e.target.value)}
                className="text-sm"
                data-testid="input-email-subject"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">본문</Label>
              <Textarea
                value={emailBody}
                onChange={e => setEmailBody(e.target.value)}
                rows={8}
                className="text-sm"
                data-testid="input-email-body"
              />
            </div>
            <p className="text-xs text-muted-foreground">PDF 견적서가 자동으로 첨부됩니다.</p>
          </div>
          <div className="border rounded-md overflow-hidden bg-muted/20">
            <div className="text-xs font-medium px-2 py-1 bg-muted border-b">견적서 미리보기</div>
            {pdfPreviewUrl && (
              <iframe
                src={pdfPreviewUrl}
                className="w-full h-[500px]"
                title="견적서 미리보기"
                data-testid="iframe-pdf-preview"
              />
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setEmailOpen(false)} data-testid="button-email-cancel">취소</Button>
          <Button onClick={handleSendEmail} disabled={sending} data-testid="button-email-send">
            {sending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
            전송
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <div className="flex items-center gap-2 flex-wrap border rounded-md px-3 py-2 bg-muted/30">
      <div className="flex items-center gap-1.5 text-xs">
        <span className="text-muted-foreground">사양명</span>
        <Input
          value={quoteName}
          onChange={e => setQuoteName(e.target.value)}
          onBlur={handleSaveQuoteName}
          placeholder="예: 기본형, 풀옵션..."
          className="h-7 text-xs w-32"
          data-testid="input-quote-name"
        />
      </div>
      <div className="flex items-center gap-1.5 text-xs">
        <span className="text-muted-foreground">견적일</span>
        {isLocked ? (
          <span className="text-xs font-medium">{quoteDate}</span>
        ) : (
          <Input
            type="date"
            value={quoteDate}
            onChange={e => setQuoteDate(e.target.value)}
            className="h-7 text-xs w-32"
            data-testid="input-quote-date"
          />
        )}
      </div>
      <div className="flex items-center gap-1.5 text-xs">
        <span className="text-muted-foreground">유효</span>
        <span className="text-xs">{addDays(quoteDate, 30)}</span>
      </div>
      {isLocked ? (
        <Select value={status} onValueChange={(v) => {
          setStatus(v);
          updateMut.mutate({ status: v });
        }}>
          <SelectTrigger className="h-7 text-xs w-20" data-testid="select-quote-status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="sent">발송</SelectItem>
            <SelectItem value="accepted">수주</SelectItem>
          </SelectContent>
        </Select>
      ) : (
        <>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="h-7 text-xs w-20" data-testid="select-quote-status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="draft">작성중</SelectItem>
            <SelectItem value="sent">발송</SelectItem>
            <SelectItem value="accepted">수주</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={handleSaveHeader} disabled={updateMut.isPending} data-testid="button-save-header">
          <Check className="h-3 w-3 mr-1" />저장
        </Button>
        </>
      )}
      <div className="flex-1" />
      {inquiry.onedriveFolderId && (
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={handleExport} disabled={exporting || items.length === 0} data-testid="button-export-onedrive">
          {exporting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Upload className="h-3 w-3 mr-1" />}
          OneDrive
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs"
        onClick={() => openOutput(`/api/quotations/${quotation.id}/download/pdf`)}
        disabled={items.length === 0}
        data-testid="button-download-pdf"
      >
        <FileDown className="h-3 w-3 mr-1" />PDF
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs"
        onClick={() => openOutput(`/api/quotations/${quotation.id}/download/xlsx`)}
        disabled={items.length === 0}
        data-testid="button-download-xlsx"
      >
        <FileDown className="h-3 w-3 mr-1" />Excel
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs"
        onClick={handleSyncToInquiry}
        disabled={syncing || items.length === 0}
        data-testid="button-sync-to-inquiry"
      >
        {syncing ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <ArrowUpToLine className="h-3 w-3 mr-1" />}
        반영
      </Button>
      <Button
        size="sm"
        variant="default"
        className="h-7 text-xs"
        onClick={openEmailDialog}
        disabled={items.length === 0}
        data-testid="button-send-email"
      >
        <Mail className="h-3 w-3 mr-1" />이메일
      </Button>
    </div>
    </>
  );
}

function QuotationDetailInline({ quotationId, inquiryId, inquiry, flushRef }: {
  quotationId: string;
  inquiryId: string;
  inquiry: Inquiry;
  flushRef: PricingFlushRef;
}) {
  const { data, isLoading } = useQuery<{ quotation: Quotation; items: QuotationItem[] }>({
    queryKey: ["/api/quotations", quotationId],
    queryFn: () => fetch(`/api/quotations/${quotationId}`).then(r => r.json()),
    enabled: !!quotationId,
  });

  const onRefresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/quotations", quotationId] });
  };

  const quotation = data?.quotation;
  const items = data?.items || [];

  const [categoryDiscounts, setCategoryDiscounts] = useState<Record<string, number>>({});
  const [totalNegoType, setTotalNegoType] = useState<"pct" | "amt">("pct");
  const [totalNegoValue, setTotalNegoValue] = useState<number>(0);

  useEffect(() => {
    if (quotation) {
      // 저장된 네고 입력을 화면 상태로. 서버 출력도 같은 parseStoredNego로 읽으므로 처음 열었을 때 화면 = 출력.
      const stored = parseStoredNego(quotation);
      setCategoryDiscounts(stored.categoryDiscounts);
      setTotalNegoType(stored.totalNegoType);
      setTotalNegoValue(stored.totalNegoValue);
    }
  }, [quotation?.id]);

  if (isLoading || !quotation) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const isLocked = quotation.status === "sent" || quotation.status === "accepted";

  const handleCategoryDiscountChange = (cat: string, val: number) => {
    setCategoryDiscounts(prev => ({ ...prev, [cat]: val }));
  };

  return (
    <div className="space-y-4">
      {isLocked && (
        <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-md px-3 py-2">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>이 견적서는 {quotation.status === "sent" ? "발송" : "수주"} 상태이므로 편집이 잠겨 있습니다. 사양명은 수정 가능하며, 내용 수정이 필요하면 복사본을 만들어주세요.</span>
        </div>
      )}
      <QuotationHeaderBar quotation={quotation} items={items} inquiry={inquiry} inquiryId={inquiryId} isLocked={isLocked} flushRef={flushRef} />

      {quotation.currency === "USD" && <UsdRateBar quotation={quotation} isLocked={isLocked} />}

      <div className="border-2 border-primary/20 rounded-lg p-3 bg-background">
        <ItemsTab
          quotation={quotation}
          items={items}
          onRefresh={onRefresh}
          isLocked={isLocked}
          categoryDiscounts={categoryDiscounts}
          onCategoryDiscountChange={handleCategoryDiscountChange}
        />
      </div>

      <PricingTab
        quotation={quotation}
        items={items}
        inquiryId={inquiryId}
        onRefresh={onRefresh}
        isLocked={isLocked}
        categoryDiscounts={categoryDiscounts}
        totalNegoType={totalNegoType}
        totalNegoValue={totalNegoValue}
        onTotalNegoTypeChange={setTotalNegoType}
        onTotalNegoValueChange={setTotalNegoValue}
        flushRef={flushRef}
      />
    </div>
  );
}

function BatchEmailDialog({ inquiryId, inquiry, quotationList, open, onOpenChange }: {
  inquiryId: string;
  inquiry: Inquiry;
  quotationList: Quotation[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { toast } = useToast();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [emailTo, setEmailTo] = useState(inquiry.snapshotEmail || "");
  const [emailCc, setEmailCc] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [sending, setSending] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);

  const { data: companySettings } = useQuery<CompanySettings>({ queryKey: ["/api/company-settings"] });

  const { data: quotationDetails } = useQuery<{ quotation: Quotation; items: QuotationItem[] }[]>({
    queryKey: ["/api/inquiries", inquiryId, "quotations", "details"],
    queryFn: async () => {
      const results = await Promise.all(
        quotationList.map(q => fetch(`/api/quotations/${q.id}`).then(r => r.json()))
      );
      return results;
    },
    enabled: open && quotationList.length > 0,
  });

  const quotationTotals = useMemo(() => {
    const map = new Map<string, string>();
    if (quotationDetails) {
      for (const detail of quotationDetails) {
        // 첨부될 PDF와 같은 공용 계산 (합계 = 최종 공급가액 + 부가세, USD는 부가세 없음)
        const t = computeQuoteTotals(detail.quotation, detail.items);
        map.set(detail.quotation.id, t.usd ? `$ ${fmtUsd(t.total)}` : `${fmtNum(t.total)}원`);
      }
    }
    return map;
  }, [quotationDetails]);

  useEffect(() => {
    if (!open) return;
    const allIds = new Set(quotationList.map(q => q.id));
    setSelectedIds(allIds);
    setPreviewId(quotationList[0]?.id || null);
    setEmailTo(inquiry.snapshotEmail || "");
    setEmailCc(companySettings?.autoCc || "");

    const names = quotationList.map(q => q.quoteName || q.quoteNumber).join(", ");
    const subject = `[에이아이엠-견적서] ${inquiry.inquiryNumber} - ${names}`;
    setEmailSubject(subject);

    const companyName = inquiry.snapshotCompanyName || "고객";
    const contactName = inquiry.snapshotContactName || "";
    if (companySettings?.emailTemplate) {
      const body = companySettings.emailTemplate
        .replace(/\{고객명\}/g, companyName)
        .replace(/\{이름\}/g, contactName)
        .replace(/\{견적번호\}/g, inquiry.inquiryNumber || "")
        .replace(/\{견적이름\}/g, names);
      setEmailBody(body);
    } else {
      setEmailBody(`안녕하세요, ${companyName}님.\n\n요청하신 견적서 ${quotationList.length}건을 첨부드립니다.\n\n검토 후 궁금하신 사항이 있으시면 언제든 연락 주시기 바랍니다.\n\n감사합니다.`);
    }
  }, [open, inquiry, quotationList, companySettings]);

  const toggleId = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (!previewId || !selectedIds.has(id)) setPreviewId(id);
  };

  const handleSend = async () => {
    if (!emailTo) {
      toast({ title: "수신자 이메일을 입력해주세요", variant: "destructive" });
      return;
    }
    if (selectedIds.size === 0) {
      toast({ title: "최소 1개 이상의 견적서를 선택하세요", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const res = await apiRequest("POST", `/api/inquiries/${inquiryId}/send-batch-email`, {
        quotationIds: Array.from(selectedIds),
        to: emailTo,
        subject: emailSubject,
        body: emailBody,
        cc: emailCc || undefined,
      });
      const result = await res.json();
      toast({ title: "이메일 전송 완료", description: result.message });
      onOpenChange(false);
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries"] });
    } catch (e: any) {
      toast({ title: "이메일 전송 실패", description: e.message, variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  const statusLabel: Record<string, string> = { draft: "작성중", sent: "발송", accepted: "수주" };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>묶음 견적서 이메일 발송</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-3">
            <div className="border rounded-md p-3 space-y-2">
              <div className="text-xs font-medium text-muted-foreground">첨부할 견적서 선택</div>
              {quotationList.map(q => {
                const total = quotationTotals.get(q.id);
                return (
                <div key={q.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`batch-check-${q.id}`}
                    checked={selectedIds.has(q.id)}
                    onCheckedChange={() => toggleId(q.id)}
                    data-testid={`checkbox-batch-${q.id}`}
                  />
                  <label
                    htmlFor={`batch-check-${q.id}`}
                    className={`text-xs cursor-pointer flex-1 flex items-center gap-1.5 ${previewId === q.id ? "font-medium" : ""}`}
                    onClick={() => setPreviewId(q.id)}
                  >
                    <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="flex-1">
                      {q.quoteNumber}
                      {q.quoteName && <span className="text-muted-foreground"> · {q.quoteName}</span>}
                    </span>
                    {total != null && (
                      <span className="text-muted-foreground text-[10px]">{total}</span>
                    )}
                    <Badge variant="secondary" className="text-[9px] px-1">
                      {statusLabel[q.status || "draft"] || q.status}
                    </Badge>
                  </label>
                </div>
                );
              })}
              <div className="text-[10px] text-muted-foreground pt-1">
                {selectedIds.size}개 선택됨 · PDF가 각각 첨부됩니다
              </div>
            </div>
            {!inquiry.snapshotEmail && (
              <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-md p-2">
                <p className="text-xs text-amber-700 dark:text-amber-400">고객 이메일이 등록되어 있지 않습니다.</p>
              </div>
            )}
            <div className="space-y-1">
              <Label className="text-xs">수신자 이메일</Label>
              <Input value={emailTo} onChange={e => setEmailTo(e.target.value)} placeholder="customer@example.com" className="text-sm" data-testid="input-batch-email-to" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">CC</Label>
              <Input value={emailCc} onChange={e => setEmailCc(e.target.value)} placeholder="cc@example.com" className="text-sm" data-testid="input-batch-email-cc" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">제목</Label>
              <Input value={emailSubject} onChange={e => setEmailSubject(e.target.value)} className="text-sm" data-testid="input-batch-email-subject" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">본문</Label>
              <Textarea value={emailBody} onChange={e => setEmailBody(e.target.value)} rows={6} className="text-sm" data-testid="input-batch-email-body" />
            </div>
          </div>
          <div className="border rounded-md overflow-hidden bg-muted/20">
            <div className="text-xs font-medium px-2 py-1 bg-muted border-b">
              견적서 미리보기
              {previewId && quotationList.find(q => q.id === previewId)?.quoteName
                ? ` — ${quotationList.find(q => q.id === previewId)?.quoteNumber} · ${quotationList.find(q => q.id === previewId)?.quoteName}`
                : previewId
                  ? ` — ${quotationList.find(q => q.id === previewId)?.quoteNumber}`
                  : ""}
            </div>
            {previewId && (
              <iframe
                key={previewId}
                src={`/api/quotations/${previewId}/download/pdf?inline=1&t=${Date.now()}`}
                className="w-full h-[460px]"
                title="견적서 미리보기"
                data-testid="iframe-batch-pdf-preview"
              />
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-batch-email-cancel">취소</Button>
          <Button onClick={handleSend} disabled={sending || selectedIds.size === 0} data-testid="button-batch-email-send">
            {sending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
            묶음 발송 ({selectedIds.size}건)
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function QuotationSection({ inquiryId, inquiry }: { inquiryId: string; inquiry: Inquiry }) {
  const { toast } = useToast();
  // AI 비서 카드의 [견적 화면에서 고치기]로 오면 그 견적을 바로 연다
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const p = new URLSearchParams(window.location.search);
    return p.get("detail") === inquiryId ? p.get("quote") : null;
  });
  const [batchEmailOpen, setBatchEmailOpen] = useState(false);
  // 열려 있는 견적의 "저장 안 한 네고·절사 먼저 저장" 함수 (PricingTab이 채운다)
  const pricingFlushRef = useRef<PricingFlush | null>(null);

  const { data: quotationList = [], isLoading } = useQuery<Quotation[]>({
    queryKey: ["/api/inquiries", inquiryId, "quotations"],
    queryFn: () => fetch(`/api/inquiries/${inquiryId}/quotations`).then(r => r.json()),
  });

  const createMut = useMutation({
    mutationFn: async () => {
      const year = String(inquiry.year).slice(-2);
      const inqNum = inquiry.inquiryNumber?.replace(/^.*?(E?\d+)$/, "$1") || "0";
      const base = `Q-${year}-${inqNum}`;
      let quoteNumber: string;
      if (quotationList.length === 0) {
        quoteNumber = base;
      } else {
        let maxRev = 0;
        for (const q of quotationList) {
          const m = q.quoteNumber.match(/-r(\d+)$/);
          if (m) {
            maxRev = Math.max(maxRev, parseInt(m[1], 10));
          }
        }
        quoteNumber = `${base}-r${maxRev + 1}`;
      }
      const today = new Date().toISOString().split("T")[0];
      const validDate = new Date();
      validDate.setDate(validDate.getDate() + 30);
      const validUntil = validDate.toISOString().split("T")[0];
      const res = await apiRequest("POST", `/api/inquiries/${inquiryId}/quotations`, {
        quoteNumber,
        quoteDate: today,
        validUntil,
      });
      return res.json();
    },
    onSuccess: (q: Quotation) => {
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
      setSelectedId(q.id);
      toast({ title: "새 견적서 생성됨" });
    },
    onError: () => toast({ title: "생성 실패", variant: "destructive" }),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/quotations/${id}`),
    onSuccess: (_data, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
      if (selectedId === deletedId) setSelectedId(null);
      toast({ title: "견적서 삭제됨" });
    },
    onError: () => toast({ title: "삭제 실패", variant: "destructive" }),
  });

  const copyMut = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/quotations/${id}/copy`);
      return res.json();
    },
    onSuccess: (q: Quotation) => {
      queryClient.invalidateQueries({ queryKey: ["/api/inquiries", inquiryId, "quotations"] });
      setSelectedId(q.id);
      toast({ title: "견적서 복사 완료" });
    },
    onError: () => toast({ title: "복사 실패", variant: "destructive" }),
  });

  const statusLabel: Record<string, string> = { draft: "작성중", sent: "발송", accepted: "수주" };

  return (
    <div className="space-y-4">
      <BatchEmailDialog
        inquiryId={inquiryId}
        inquiry={inquiry}
        quotationList={quotationList}
        open={batchEmailOpen}
        onOpenChange={setBatchEmailOpen}
      />
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap flex-1">
          {isLoading && <span className="text-xs text-muted-foreground">불러오는 중...</span>}
          {quotationList.map(q => {
            const qLocked = q.status === "sent" || q.status === "accepted";
            return (
            <div key={q.id} className="flex items-center gap-1">
              <Button
                size="sm"
                variant={selectedId === q.id ? "default" : "outline"}
                className="text-xs px-3"
                onClick={() => setSelectedId(selectedId === q.id ? null : q.id)}
                data-testid={`quotation-row-${q.id}`}
              >
                {qLocked && <Lock className="h-3 w-3 mr-1" />}
                {!qLocked && <FileText className="h-3 w-3 mr-1" />}
                <span>
                  {q.quoteNumber}
                  {q.quoteName && <span className="text-muted-foreground"> · {q.quoteName}</span>}
                </span>
                <Badge
                  variant={q.status === "accepted" ? "default" : "secondary"}
                  className="text-[9px] ml-1.5 px-1"
                >
                  {statusLabel[q.status || "draft"] || q.status}
                </Badge>
              </Button>
              {selectedId === q.id && qLocked && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-xs"
                  onClick={(e) => {
                    e.stopPropagation();
                    copyMut.mutate(q.id);
                  }}
                  disabled={copyMut.isPending}
                  data-testid={`button-copy-quotation-${q.id}`}
                >
                  <Copy className="h-3 w-3 mr-1" />복사
                </Button>
              )}
              {selectedId === q.id && !qLocked && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (confirm("이 견적서를 삭제하시겠습니까?")) deleteMut.mutate(q.id);
                  }}
                  data-testid={`button-delete-quotation-${q.id}`}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
            );
          })}
        </div>
        {quotationList.length >= 2 && (
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              // 열려 있는 견적에 저장 안 한 네고·절사가 있으면 먼저 저장 (첨부 PDF는 저장된 값으로 만들어짐)
              try {
                await (pricingFlushRef.current?.() ?? null);
              } catch (e: any) {
                toast({ title: "가격 저장 실패", description: e.message, variant: "destructive" });
                return;
              }
              setBatchEmailOpen(true);
            }}
            data-testid="button-batch-email"
          >
            <Mail className="h-3 w-3 mr-1" />묶음 발송
          </Button>
        )}
        <Button size="sm" onClick={() => createMut.mutate()} disabled={createMut.isPending} data-testid="button-new-quotation">
          <Plus className="h-3 w-3 mr-1" />새 견적서
        </Button>
      </div>

      {!selectedId && quotationList.length === 0 && !isLoading && (
        <div className="text-sm text-muted-foreground text-center py-8 border rounded-md">
          아직 견적서가 없습니다. "새 견적서" 버튼으로 작성을 시작하세요.
        </div>
      )}

      {!selectedId && quotationList.length > 0 && (
        <div className="text-sm text-muted-foreground text-center py-8 border rounded-md">
          위에서 견적서를 선택하세요.
        </div>
      )}

      {selectedId && (
        <QuotationDetailInline
          key={selectedId}
          quotationId={selectedId}
          inquiryId={inquiryId}
          inquiry={inquiry}
          flushRef={pricingFlushRef}
        />
      )}
    </div>
  );
}

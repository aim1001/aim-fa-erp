import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useState, useRef, useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Settings, Upload, Trash2, Save, Building2, FileText, Mail, ShoppingCart, CalendarDays, Send, CheckCircle, XCircle, Loader2, Users, Wrench, RefreshCw, Link2, ChevronDown, ChevronUp, Cloud, Unlink, WifiOff, AlertCircle, CheckCircle2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import type { CompanySettings, Staff } from "@shared/schema";
import { DEFAULT_HEADER_EN, DEFAULT_CONTRACT_EN, DEFAULT_NOTES_EN } from "@shared/quotation-en";
import StaffSearchPopover from "@/components/staff-search-popover";

const DEFAULT_QUOTATION_NOTES = `[제외사항]
- 기술지원료
- 모니터, 키보드, 마우스, 배선 설치 및 배선
- 피더용 SMPS(24V 5A 이상), 조명용 SMPS(24V 2.5A 이상)

[기술지원]
- 현장 출장 1MD: 60만원 (8시간, 이동시간 제외, 숙식비 제외)
  대전 이남 80만원
- 원격 기술지원: 4시간 20만원`;

export default function SettingsPage() {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const signatureInputRef = useRef<HTMLInputElement>(null);
  const sealInputRef = useRef<HTMLInputElement>(null);
  const [sealVersion, setSealVersion] = useState(0);

  const { data: settings, isLoading } = useQuery<CompanySettings>({
    queryKey: ["/api/company-settings"],
  });

  const { data: staffList } = useQuery<Staff[]>({
    queryKey: ["/api/staff"],
  });

  const { data: onedriveStatus, isLoading: statusLoading } = useQuery<{
    connected: boolean; message: string; expiresAt?: string; accountInfo?: string; errorType?: string; authUrl?: string;
  } | null>({
    queryKey: ["/api/onedrive/status"],
    refetchInterval: 5 * 60 * 1000,
    staleTime: 2 * 60 * 1000,
  });

  const connectMutation = useMutation({
    mutationFn: async () => { const res = await apiRequest("GET", "/api/onedrive/auth"); return res.json(); },
    onSuccess: (data) => { if (data.authUrl) window.open(data.authUrl, "_blank"); },
    onError: (err: Error) => toast({ title: "연결 시작 실패", description: err.message, variant: "destructive" }),
  });

  const disconnectMutation = useMutation({
    mutationFn: async () => { const res = await apiRequest("POST", "/api/onedrive/disconnect"); return res.json(); },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/onedrive/status"] }); toast({ title: "연결 해제됨" }); },
    onError: (err: Error) => toast({ title: "연결 해제 실패", description: err.message, variant: "destructive" }),
  });

  const refreshMutation = useMutation({
    mutationFn: async () => { const res = await apiRequest("POST", "/api/onedrive/refresh"); return res.json(); },
    onSuccess: (data) => { queryClient.setQueryData(["/api/onedrive/status"], data); toast({ title: data.connected ? "연결 확인됨" : "연결 실패", description: data.message, variant: data.connected ? "default" : "destructive" }); },
    onError: (err: Error) => toast({ title: "연결 확인 실패", description: err.message, variant: "destructive" }),
  });

  const syncMutation = useMutation({
    mutationFn: async () => { const res = await apiRequest("POST", "/api/sync-onedrive"); return res.json(); },
    onSuccess: (data) => { toast({ title: "동기화 완료", description: data.message }); queryClient.invalidateQueries({ queryKey: ["/api/inquiries"] }); queryClient.invalidateQueries({ queryKey: ["/api/main-dashboard"] }); },
    onError: (err: Error) => toast({ title: "동기화 실패", description: err.message, variant: "destructive" }),
  });

  const [form, setForm] = useState({
    companyName: "",
    businessNumber: "",
    representative: "",
    address: "",
    phone: "",
    fax: "",
    email: "",
    bankInfo: "",
    website: "",
    autoCc: "",
    emailTemplate: "",
    quotationNotesTemplate: "",
    quotationHeaderEn: "",
    quotationTermsEn: "",
    quotationNotesTemplateEn: "",
    salesDefaultStaffId: "" as string | null,
    projectDefaultStaffId: "" as string | null,
    poDefaultStaffId: "" as string | null,
    financeDefaultStaffId: "" as string | null,
    poDefaultPaymentTerms: "입고후 익월말",
    poDefaultWarrantyTerms: "하자보증 1년",
    poAutoCc: "",
    poEmailTemplate: "",
    poCalendarId: "sales@aim-fa.com",
    emailSubjectTemplate: "",
  });

  const [categoryOrder, setCategoryOrder] = useState<string[]>([]);

  const [salesDefaultContactPerson, setSalesDefaultContactPerson] = useState("");
  const [projectDefaultContactPerson, setProjectDefaultContactPerson] = useState("");
  const [poDefaultContactPerson, setPoDefaultContactPerson] = useState("");
  const [financeDefaultContactPerson, setFinanceDefaultContactPerson] = useState("");

  useEffect(() => {
    if (settings) {
      setForm({
        companyName: settings.companyName || "",
        businessNumber: settings.businessNumber || "",
        representative: settings.representative || "",
        address: settings.address || "",
        phone: settings.phone || "",
        fax: settings.fax || "",
        email: settings.email || "",
        bankInfo: settings.bankInfo || "",
        website: settings.website || "",
        autoCc: settings.autoCc || "",
        emailTemplate: settings.emailTemplate || "",
        quotationNotesTemplate: settings.quotationNotesTemplate || DEFAULT_QUOTATION_NOTES,
        quotationHeaderEn: settings.quotationHeaderEn || DEFAULT_HEADER_EN,
        quotationTermsEn: settings.quotationTermsEn || DEFAULT_CONTRACT_EN,
        quotationNotesTemplateEn: settings.quotationNotesTemplateEn || DEFAULT_NOTES_EN,
        salesDefaultStaffId: settings.salesDefaultStaffId || null,
        projectDefaultStaffId: settings.projectDefaultStaffId || null,
        poDefaultStaffId: settings.poDefaultStaffId || null,
        financeDefaultStaffId: settings.financeDefaultStaffId || null,
        poDefaultPaymentTerms: settings.poDefaultPaymentTerms || "입고후 익월말",
        poDefaultWarrantyTerms: settings.poDefaultWarrantyTerms || "하자보증 1년",
        poAutoCc: settings.poAutoCc || "",
        poEmailTemplate: settings.poEmailTemplate || "",
        poCalendarId: settings.poCalendarId || "sales@aim-fa.com",
        emailSubjectTemplate: settings.emailSubjectTemplate || "",
      });
      try {
        setCategoryOrder(JSON.parse((settings as any).quotationCategoryOrder || "[]"));
      } catch {
        setCategoryOrder([]);
      }
      if (staffList) {
        if (settings.salesDefaultStaffId) {
          const s = staffList.find(st => st.id === settings.salesDefaultStaffId);
          if (s) setSalesDefaultContactPerson(s.name);
        }
        if (settings.projectDefaultStaffId) {
          const s = staffList.find(st => st.id === settings.projectDefaultStaffId);
          if (s) setProjectDefaultContactPerson(s.name);
        }
        if (settings.poDefaultStaffId) {
          const s = staffList.find(st => st.id === settings.poDefaultStaffId);
          if (s) setPoDefaultContactPerson(s.name);
        }
        if (settings.financeDefaultStaffId) {
          const s = staffList.find(st => st.id === settings.financeDefaultStaffId);
          if (s) setFinanceDefaultContactPerson(s.name);
        }
      }
    }
  }, [settings, staffList]);

  const saveMutation = useMutation({
    mutationFn: async (data: typeof form) => {
      const res = await apiRequest("PUT", "/api/company-settings", {
        ...data,
        quotationCategoryOrder: JSON.stringify(categoryOrder),
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/company-settings"] });
      toast({ title: "저장 완료", description: "설정이 저장되었습니다." });
    },
    onError: (err: Error) => {
      toast({ title: "저장 실패", description: err.message, variant: "destructive" });
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("logo", file);
      const res = await fetch("/api/company-settings/logo", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!res.ok) throw new Error("업로드 실패");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/company-settings"] });
      toast({ title: "업로드 완료", description: "로고가 업로드되었습니다." });
    },
    onError: (err: Error) => {
      toast({ title: "업로드 실패", description: err.message, variant: "destructive" });
    },
  });

  const removeLogo = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", "/api/company-settings", { ...form, logoUrl: null, logoData: null });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/company-settings"] });
      toast({ title: "삭제 완료", description: "로고가 삭제되었습니다." });
    },
  });

  const uploadSignatureMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("signature", file);
      const res = await fetch("/api/company-settings/signature", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!res.ok) throw new Error("업로드 실패");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/company-settings"] });
      toast({ title: "업로드 완료", description: "서명이 업로드되었습니다." });
    },
    onError: (err: Error) => {
      toast({ title: "업로드 실패", description: err.message, variant: "destructive" });
    },
  });

  // 거래명세표 도장: 파일이 있으면 등록, 없으면 삭제
  const sealMutation = useMutation({
    mutationFn: async (file: File | null) => {
      const formData = new FormData();
      if (file) formData.append("seal", file);
      const res = await fetch("/api/company-settings/seal", { method: file ? "POST" : "DELETE", body: file ? formData : undefined, credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "도장 저장 실패");
      return !!file;
    },
    onSuccess: (added) => {
      setSealVersion((v) => v + 1);
      queryClient.invalidateQueries({ queryKey: ["/api/company-settings"] });
      toast({ title: added ? "도장이 등록되었습니다" : "도장이 삭제되었습니다" });
    },
    onError: (err: Error) => toast({ title: "도장 저장 실패", description: err.message, variant: "destructive" }),
  });

  const removeSignature = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", "/api/company-settings", { ...form, signatureUrl: null, signatureData: null });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/company-settings"] });
      toast({ title: "삭제 완료", description: "서명이 삭제되었습니다." });
    },
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) uploadMutation.mutate(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSignatureChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) uploadSignatureMutation.mutate(file);
    if (signatureInputRef.current) signatureInputRef.current.value = "";
  };

  const updateField = (field: string, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  if (isLoading) {
    return (
      <div className="p-6 space-y-4" data-testid="settings-loading">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const fields: { key: keyof typeof form; label: string; placeholder: string }[] = [
    { key: "companyName", label: "상호명", placeholder: "회사명을 입력하세요" },
    { key: "businessNumber", label: "사업자등록번호", placeholder: "000-00-00000" },
    { key: "representative", label: "대표자", placeholder: "대표자명" },
    { key: "address", label: "주소", placeholder: "사업장 주소" },
    { key: "phone", label: "전화번호", placeholder: "02-0000-0000" },
    { key: "fax", label: "팩스", placeholder: "02-0000-0000" },
    { key: "email", label: "이메일", placeholder: "info@company.com" },
    { key: "website", label: "홈페이지", placeholder: "www.company.com" },
  ];

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6 max-w-3xl mx-auto space-y-6">
        <div className="flex items-center gap-3">
          <Settings className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold" data-testid="text-settings-title">설정</h1>
        </div>

        <Tabs defaultValue="company" className="w-full">
          <TabsList className="grid w-full grid-cols-7">
            <TabsTrigger value="company" data-testid="tab-company-info">
              <Building2 className="h-4 w-4 mr-2" />
              회사 정보
            </TabsTrigger>
            <TabsTrigger value="quotation" data-testid="tab-quotation-settings">
              <FileText className="h-4 w-4 mr-2" />
              견적서
            </TabsTrigger>
            <TabsTrigger value="purchaseOrder" data-testid="tab-purchase-order-settings">
              <ShoppingCart className="h-4 w-4 mr-2" />
              발주서
            </TabsTrigger>
            <TabsTrigger value="staff-defaults" data-testid="tab-staff-defaults">
              <Users className="h-4 w-4 mr-2" />
              담당자
            </TabsTrigger>
            <TabsTrigger value="telegram" data-testid="tab-telegram-settings">
              <Send className="h-4 w-4 mr-2" />
              텔레그램
            </TabsTrigger>
            <TabsTrigger value="onedrive" data-testid="tab-onedrive">
              <Cloud className="h-4 w-4 mr-2" />
              OneDrive
              {!statusLoading && onedriveStatus?.connected && <CheckCircle2 className="h-3 w-3 ml-1 text-green-500" />}
              {!statusLoading && onedriveStatus && !onedriveStatus.connected && <WifiOff className="h-3 w-3 ml-1 text-destructive" />}
            </TabsTrigger>
            <TabsTrigger value="admin-tools" data-testid="tab-admin-tools">
              <Wrench className="h-4 w-4 mr-2" />
              관리도구
            </TabsTrigger>
          </TabsList>

          <TabsContent value="company" className="space-y-6 mt-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Upload className="h-4 w-4" />
                  회사 로고
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-6">
                  <div className="w-32 h-32 border-2 border-dashed rounded-lg flex items-center justify-center bg-muted/30 overflow-hidden">
                    {(settings?.logoData || settings?.logoUrl) ? (
                      <img
                        src={settings.logoData || settings.logoUrl}
                        alt="회사 로고"
                        className="w-full h-full object-contain p-2"
                        data-testid="img-company-logo"
                      />
                    ) : (
                      <Building2 className="h-12 w-12 text-muted-foreground/40" />
                    )}
                  </div>
                  <div className="space-y-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/svg+xml,image/webp"
                      className="hidden"
                      onChange={handleFileChange}
                      data-testid="input-logo-file"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadMutation.isPending}
                      data-testid="button-upload-logo"
                    >
                      <Upload className="h-4 w-4 mr-1" />
                      {uploadMutation.isPending ? "업로드 중..." : "로고 업로드"}
                    </Button>
                    {(settings?.logoData || settings?.logoUrl) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() => removeLogo.mutate()}
                        disabled={removeLogo.isPending}
                        data-testid="button-remove-logo"
                      >
                        <Trash2 className="h-4 w-4 mr-1" />
                        로고 삭제
                      </Button>
                    )}
                    <p className="text-xs text-muted-foreground">
                      PNG, JPG, SVG, WebP (최대 5MB)
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Upload className="h-4 w-4" />
                  대표이사 서명
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-6">
                  <div className="w-32 h-20 border-2 border-dashed rounded-lg flex items-center justify-center bg-muted/30 overflow-hidden">
                    {(settings?.signatureData || settings?.signatureUrl) ? (
                      <img
                        src={settings.signatureData || settings.signatureUrl}
                        alt="대표이사 서명"
                        className="w-full h-full object-contain p-2"
                        data-testid="img-signature"
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground/40">서명 없음</span>
                    )}
                  </div>
                  <div className="space-y-2">
                    <input
                      ref={signatureInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/svg+xml,image/webp"
                      className="hidden"
                      onChange={handleSignatureChange}
                      data-testid="input-signature-file"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => signatureInputRef.current?.click()}
                      disabled={uploadSignatureMutation.isPending}
                      data-testid="button-upload-signature"
                    >
                      <Upload className="h-4 w-4 mr-1" />
                      {uploadSignatureMutation.isPending ? "업로드 중..." : "서명 업로드"}
                    </Button>
                    {(settings?.signatureData || settings?.signatureUrl) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() => removeSignature.mutate()}
                        disabled={removeSignature.isPending}
                        data-testid="button-remove-signature"
                      >
                        <Trash2 className="h-4 w-4 mr-1" />
                        서명 삭제
                      </Button>
                    )}
                    <p className="text-xs text-muted-foreground">
                      PNG, JPG (투명 배경 PNG 권장, 최대 5MB)
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Upload className="h-4 w-4" />
                  거래명세표 도장
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-6">
                  <div className="w-32 h-20 border-2 border-dashed rounded-lg flex items-center justify-center bg-muted/30 overflow-hidden">
                    {(settings as any)?.hasSeal ? (
                      <img src={`/api/company-settings/seal?v=${sealVersion}`} alt="회사 도장" className="w-full h-full object-contain p-2" data-testid="img-seal" />
                    ) : (
                      <span className="text-xs text-muted-foreground/40">도장 없음</span>
                    )}
                  </div>
                  <div className="space-y-2">
                    <input
                      ref={sealInputRef}
                      type="file"
                      accept="image/png,image/jpeg"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) sealMutation.mutate(file);
                        e.target.value = "";
                      }}
                      data-testid="input-seal-file"
                    />
                    <Button variant="outline" size="sm" onClick={() => sealInputRef.current?.click()} disabled={sealMutation.isPending} data-testid="button-upload-seal">
                      <Upload className="h-4 w-4 mr-1" />
                      도장 바꾸기
                    </Button>
                    {(settings as any)?.hasSeal && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() => window.confirm("도장을 삭제할까요? 앞으로 만드는 거래명세표에 도장이 찍히지 않습니다.") && sealMutation.mutate(null)}
                        disabled={sealMutation.isPending}
                        data-testid="button-remove-seal"
                      >
                        <Trash2 className="h-4 w-4 mr-1" />
                        도장 삭제
                      </Button>
                    )}
                    <p className="text-xs text-muted-foreground">PNG, JPG (투명 배경 PNG 권장, 최대 2MB)</p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Building2 className="h-4 w-4" />
                  기본 정보
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {fields.map(({ key, label, placeholder }) => (
                    <div key={key} className={key === "address" ? "md:col-span-2" : ""}>
                      <Label htmlFor={key} className="text-sm font-medium">{label}</Label>
                      <Input
                        id={key}
                        value={form[key]}
                        onChange={(e) => updateField(key, e.target.value)}
                        placeholder={placeholder}
                        className="mt-1"
                        data-testid={`input-${key}`}
                      />
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">입금 계좌 정보</CardTitle>
              </CardHeader>
              <CardContent>
                <Textarea
                  value={form.bankInfo}
                  onChange={(e) => updateField("bankInfo", e.target.value)}
                  placeholder="은행명, 계좌번호, 예금주 등을 입력하세요"
                  rows={3}
                  data-testid="input-bankInfo"
                />
              </CardContent>
            </Card>

            <div className="flex justify-end pb-6">
              <Button
                onClick={() => saveMutation.mutate(form)}
                disabled={saveMutation.isPending}
                data-testid="button-save-company-settings"
              >
                <Save className="h-4 w-4 mr-1" />
                {saveMutation.isPending ? "저장 중..." : "저장"}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="quotation" className="space-y-6 mt-6">
            <CategoryOrderCard
              categoryOrder={categoryOrder}
              setCategoryOrder={setCategoryOrder}
            />

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileText className="h-4 w-4" />
                  제외사항 및 기술지원 기본 템플릿
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Textarea
                  value={form.quotationNotesTemplate}
                  onChange={(e) => updateField("quotationNotesTemplate", e.target.value)}
                  placeholder={DEFAULT_QUOTATION_NOTES}
                  rows={10}
                  className="font-mono text-sm"
                  data-testid="input-quotationNotesTemplate"
                />
                <div className="flex items-center justify-between mt-2">
                  <p className="text-xs text-muted-foreground">
                    견적서 작성 시 [제외사항]과 [기술지원] 항목의 기본 내용으로 사용됩니다.
                  </p>
                  <button
                    type="button"
                    className="text-xs text-blue-500 hover:underline"
                    onClick={() => updateField("quotationNotesTemplate", DEFAULT_QUOTATION_NOTES)}
                    data-testid="button-reset-quotation-notes"
                  >
                    기본값으로 초기화
                  </button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileText className="h-4 w-4" />
                  영문(USD) 견적서
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label className="text-sm">좌상단 회사 정보 (첫 줄은 굵게 표시)</Label>
                  <Textarea
                    value={form.quotationHeaderEn}
                    onChange={(e) => updateField("quotationHeaderEn", e.target.value)}
                    rows={7}
                    className="font-mono text-sm"
                    data-testid="input-quotationHeaderEn"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-sm">해외 계약내용 기본값 (■ Delivery &amp; Payment / ■ Warranty &amp; Liability)</Label>
                  <Textarea
                    value={form.quotationTermsEn}
                    onChange={(e) => updateField("quotationTermsEn", e.target.value)}
                    rows={8}
                    className="font-mono text-sm"
                    data-testid="input-quotationTermsEn"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-sm">해외 견적 비고 기본값 ([Exclusions] / [Technical support])</Label>
                  <Textarea
                    value={form.quotationNotesTemplateEn}
                    onChange={(e) => updateField("quotationNotesTemplateEn", e.target.value)}
                    rows={7}
                    className="font-mono text-sm"
                    data-testid="input-quotationNotesTemplateEn"
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  결제조건·납기는 국내와 같이 인콰이어리 계약조건과 견적 납기 일수를 영어로 바꿔 출력합니다. 해외 인콰이어리에 계약내용이 비어 있으면 위 계약내용 기본값(EXW, 고객 특송계정 픽업)이 들어갑니다.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Mail className="h-4 w-4" />
                  이메일 자동 CC
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Input
                  value={form.autoCc}
                  onChange={(e) => updateField("autoCc", e.target.value)}
                  placeholder="houns9@aim-fa.com,yups@aim-fa.com"
                  data-testid="input-autoCc"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  견적 이메일 발송 시 자동으로 CC에 추가됩니다. 여러 이메일은 쉼표(,)로 구분하세요.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Mail className="h-4 w-4" />
                  이메일 제목 템플릿
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Input
                  value={form.emailSubjectTemplate}
                  onChange={(e) => updateField("emailSubjectTemplate", e.target.value)}
                  placeholder="에이아이엠_{견적번호}, {견적이름}"
                  data-testid="input-emailSubjectTemplate"
                />
                <div className="flex items-center justify-between mt-2">
                  <p className="text-xs text-muted-foreground">
                    치환 변수: <code>{"{견적번호}"}</code>, <code>{"{견적이름}"}</code>, <code>{"{고객명}"}</code>. 비워두면 기본값 사용.
                  </p>
                  <button
                    type="button"
                    className="text-xs text-blue-500 hover:underline"
                    onClick={() => updateField("emailSubjectTemplate", "에이아이엠_{견적번호}, {견적이름}")}
                    data-testid="button-reset-email-subject"
                  >
                    기본값으로 초기화
                  </button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Mail className="h-4 w-4" />
                  이메일 본문 템플릿
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Textarea
                  value={form.emailTemplate}
                  onChange={(e) => updateField("emailTemplate", e.target.value)}
                  placeholder={"안녕하세요, {고객명}님.\n\n요청하신 견적서를 첨부드립니다.\n\n견적번호: {견적번호}\n\n검토 후 궁금하신 사항이 있으시면 언제든 연락 주시기 바랍니다.\n\n감사합니다."}
                  rows={8}
                  data-testid="input-emailTemplate"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  견적 이메일 발송 시 기본 본문으로 사용됩니다. 치환 변수: <code>{"{고객명}"}</code>, <code>{"{이름}"}</code>, <code>{"{견적번호}"}</code>, <code>{"{견적이름}"}</code>
                </p>
              </CardContent>
            </Card>

            <div className="flex justify-end pb-6">
              <Button
                onClick={() => saveMutation.mutate(form)}
                disabled={saveMutation.isPending}
                data-testid="button-save-quotation-settings"
              >
                <Save className="h-4 w-4 mr-1" />
                {saveMutation.isPending ? "저장 중..." : "저장"}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="purchaseOrder" className="space-y-6 mt-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ShoppingCart className="h-4 w-4" />
                  발주서 기본값 설정
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label className="text-sm">기본 담당자</Label>
                  <p className="text-xs text-muted-foreground mb-1">발주서 작성 시 자동으로 설정될 담당자입니다.</p>
                  <StaffSearchPopover
                    staffList={staffList || []}
                    selectedStaffId={form.poDefaultStaffId || ""}
                    contactPerson={poDefaultContactPerson}
                    onSelect={(sid, name) => {
                      setForm(f => ({ ...f, poDefaultStaffId: sid || null }));
                      setPoDefaultContactPerson(name);
                    }}
                  />
                </div>
                <div>
                  <Label className="text-sm">기본 지급조건</Label>
                  <p className="text-xs text-muted-foreground mb-1">발주서 작성 시 기본 지급조건 텍스트입니다.</p>
                  <Input
                    value={form.poDefaultPaymentTerms}
                    onChange={(e) => updateField("poDefaultPaymentTerms", e.target.value)}
                    placeholder="입고후 익월말"
                    data-testid="input-po-default-payment-terms"
                  />
                </div>
                <div>
                  <Label className="text-sm">기본 보증조건</Label>
                  <p className="text-xs text-muted-foreground mb-1">발주서 작성 시 기본 보증조건 텍스트입니다.</p>
                  <Input
                    value={form.poDefaultWarrantyTerms}
                    onChange={(e) => updateField("poDefaultWarrantyTerms", e.target.value)}
                    placeholder="하자보증 1년"
                    data-testid="input-po-default-warranty-terms"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Mail className="h-4 w-4" />
                  발주서 이메일 자동 CC
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Input
                  value={form.poAutoCc}
                  onChange={(e) => updateField("poAutoCc", e.target.value)}
                  placeholder="houns9@aim-fa.com,yups@aim-fa.com"
                  data-testid="input-poAutoCc"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  발주서 이메일 발송 시 자동으로 CC에 추가됩니다. 여러 이메일은 쉼표(,)로 구분하세요.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Mail className="h-4 w-4" />
                  발주서 이메일 본문 템플릿
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Textarea
                  value={form.poEmailTemplate}
                  onChange={(e) => updateField("poEmailTemplate", e.target.value)}
                  placeholder={"안녕하세요.\n\n발주서를 송부드립니다.\n\n발주번호: {발주번호}\n입고예정일: {입고일자}\n\n검토 후 회신 부탁드립니다.\n\n감사합니다."}
                  rows={8}
                  data-testid="input-poEmailTemplate"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  발주서 이메일 발송 시 기본 본문으로 사용됩니다. 치환 변수: <code>{"{발주번호}"}</code>, <code>{"{입고일자}"}</code>, <code>{"{구매처명}"}</code>, <code>{"{담당자명}"}</code>
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="py-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarDays className="h-4 w-4" />
                  입고일정 캘린더
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Input
                  value={form.poCalendarId}
                  onChange={(e) => updateField("poCalendarId", e.target.value)}
                  placeholder="sales@aim-fa.com"
                  data-testid="input-poCalendarId"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  발주서 예정입고일을 등록할 Google Calendar ID입니다.
                </p>
              </CardContent>
            </Card>

            <div className="flex justify-end pb-6">
              <Button
                onClick={() => saveMutation.mutate(form)}
                disabled={saveMutation.isPending}
                data-testid="button-save-po-settings"
              >
                <Save className="h-4 w-4 mr-1" />
                {saveMutation.isPending ? "저장 중..." : "저장"}
              </Button>
            </div>
          </TabsContent>
          <TabsContent value="staff-defaults" className="space-y-6 mt-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="h-4 w-4" />
                  영역별 기본 담당자
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                <p className="text-sm text-muted-foreground">각 영역에서 할일/일정 추가 시 자동으로 선택될 기본 담당자를 설정합니다.</p>
                <div>
                  <Label className="text-sm font-medium">영업</Label>
                  <p className="text-xs text-muted-foreground mb-1.5">인콰이어리 할일 추가 시 기본 담당자</p>
                  <StaffSearchPopover
                    staffList={staffList || []}
                    selectedStaffId={form.salesDefaultStaffId || ""}
                    contactPerson={salesDefaultContactPerson}
                    onSelect={(sid, name) => {
                      setForm(f => ({ ...f, salesDefaultStaffId: sid || null }));
                      setSalesDefaultContactPerson(name);
                    }}
                    data-testid="select-sales-default-staff"
                  />
                </div>
                <div>
                  <Label className="text-sm font-medium">프로젝트</Label>
                  <p className="text-xs text-muted-foreground mb-1.5">프로젝트 할일 추가 시 기본 담당자</p>
                  <StaffSearchPopover
                    staffList={staffList || []}
                    selectedStaffId={form.projectDefaultStaffId || ""}
                    contactPerson={projectDefaultContactPerson}
                    onSelect={(sid, name) => {
                      setForm(f => ({ ...f, projectDefaultStaffId: sid || null }));
                      setProjectDefaultContactPerson(name);
                    }}
                    data-testid="select-project-default-staff"
                  />
                </div>
                <div>
                  <Label className="text-sm font-medium">구매발주</Label>
                  <p className="text-xs text-muted-foreground mb-1.5">구매발주 할일 추가 시 기본 담당자</p>
                  <StaffSearchPopover
                    staffList={staffList || []}
                    selectedStaffId={form.poDefaultStaffId || ""}
                    contactPerson={poDefaultContactPerson}
                    onSelect={(sid, name) => {
                      setForm(f => ({ ...f, poDefaultStaffId: sid || null }));
                      setPoDefaultContactPerson(name);
                    }}
                    data-testid="select-po-default-staff"
                  />
                </div>
                <div>
                  <Label className="text-sm font-medium">경영지원</Label>
                  <p className="text-xs text-muted-foreground mb-1.5">경영지원 할일 추가 시 기본 담당자</p>
                  <StaffSearchPopover
                    staffList={staffList || []}
                    selectedStaffId={form.financeDefaultStaffId || ""}
                    contactPerson={financeDefaultContactPerson}
                    onSelect={(sid, name) => {
                      setForm(f => ({ ...f, financeDefaultStaffId: sid || null }));
                      setFinanceDefaultContactPerson(name);
                    }}
                    data-testid="select-finance-default-staff"
                  />
                </div>
              </CardContent>
            </Card>
            <div className="flex justify-end pb-6">
              <Button
                onClick={() => saveMutation.mutate(form)}
                disabled={saveMutation.isPending}
                data-testid="button-save-staff-defaults"
              >
                <Save className="h-4 w-4 mr-1" />
                {saveMutation.isPending ? "저장 중..." : "저장"}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="onedrive" className="space-y-6 mt-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Cloud className="h-4 w-4" />
                  OneDrive 연결
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center gap-3 p-3 border rounded-lg">
                  {statusLoading ? (
                    <><RefreshCw className="h-4 w-4 animate-spin text-muted-foreground" /><span className="text-sm text-muted-foreground">확인 중...</span></>
                  ) : !onedriveStatus ? (
                    <><AlertCircle className="h-4 w-4 text-muted-foreground" /><span className="text-sm text-muted-foreground">상태 확인 불가</span></>
                  ) : onedriveStatus.connected ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-green-500 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-green-700 dark:text-green-400">연결됨</div>
                        <div className="text-xs text-muted-foreground truncate">{onedriveStatus.accountInfo || onedriveStatus.message}</div>
                      </div>
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-4 w-4 text-destructive shrink-0" />
                      <div className="flex-1">
                        <div className="text-sm font-medium text-destructive">연결 안 됨</div>
                        <div className="text-xs text-muted-foreground">{onedriveStatus.message}</div>
                      </div>
                    </>
                  )}
                </div>

                {onedriveStatus?.connected ? (
                  <div className="flex gap-2">
                    <Button variant="secondary" onClick={() => syncMutation.mutate()} disabled={syncMutation.isPending} className="flex-1">
                      <RefreshCw className={`h-4 w-4 mr-2 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                      {syncMutation.isPending ? "동기화 중..." : "OneDrive 동기화"}
                    </Button>
                    <Button variant="outline" onClick={() => refreshMutation.mutate()} disabled={refreshMutation.isPending}>
                      <RefreshCw className={`h-4 w-4 mr-2 ${refreshMutation.isPending ? "animate-spin" : ""}`} />
                      연결 확인
                    </Button>
                    <Button variant="ghost" onClick={() => disconnectMutation.mutate()} disabled={disconnectMutation.isPending} className="text-destructive hover:text-destructive">
                      <Unlink className="h-4 w-4 mr-2" />
                      연결 해제
                    </Button>
                  </div>
                ) : !statusLoading && (
                  <Button onClick={() => connectMutation.mutate()} disabled={connectMutation.isPending} className="w-full">
                    <Link2 className="h-4 w-4 mr-2" />
                    {connectMutation.isPending ? "연결 중..." : "OneDrive 연결"}
                  </Button>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="telegram" className="space-y-6 mt-6">
            <TelegramSettings />
          </TabsContent>

          <TabsContent value="admin-tools" className="space-y-6 mt-6">
            <GoogleOAuthSettings />
            <GoogleContactsSync />
            <AdminToolsSettings />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function CategoryOrderCard({ categoryOrder, setCategoryOrder }: {
  categoryOrder: string[];
  setCategoryOrder: React.Dispatch<React.SetStateAction<string[]>>;
}) {
  const [newCategory, setNewCategory] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const { data: items = [] } = useQuery<any[]>({ queryKey: ["/api/items"] });

  // 기존 아이템에서 카테고리 추출 (이미 순서에 없는 것만)
  const availableCategories = useMemo(() => {
    const all = Array.from(new Set(items.map((i: any) => i.category1).filter(Boolean))).sort() as string[];
    return all.filter(c => !categoryOrder.includes(c));
  }, [items, categoryOrder]);

  const filteredOptions = useMemo(() => {
    if (!newCategory.trim()) return availableCategories;
    const q = newCategory.toLowerCase();
    return availableCategories.filter(c => c.toLowerCase().includes(q));
  }, [availableCategories, newCategory]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [dropdownOpen]);

  const addCategory = (val: string) => {
    const trimmed = val.trim();
    if (trimmed && !categoryOrder.includes(trimmed)) {
      setCategoryOrder(prev => [...prev, trimmed]);
    }
    setNewCategory("");
    setDropdownOpen(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <FileText className="h-4 w-4" />
          견적 카테고리 정렬 순서
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">견적서 카테고리가 이 순서대로 표시됩니다. 목록에 없는 카테고리는 맨 뒤에 표시됩니다.</p>
        <div className="space-y-2">
          {categoryOrder.map((cat, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground w-5 text-right">{idx + 1}.</span>
              <div className="flex-1 h-8 px-3 flex items-center border rounded-md bg-muted/30 text-sm font-medium">
                {cat}
              </div>
              <Button variant="ghost" size="icon" className="h-8 w-8" disabled={idx === 0}
                onClick={() => setCategoryOrder(prev => {
                  const next = [...prev];
                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                  return next;
                })}>
                <ChevronUp className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="icon" className="h-8 w-8" disabled={idx === categoryOrder.length - 1}
                onClick={() => setCategoryOrder(prev => {
                  const next = [...prev];
                  [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                  return next;
                })}>
                <ChevronDown className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive"
                onClick={() => setCategoryOrder(prev => prev.filter((_, i) => i !== idx))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>

        {/* 콤보박스 추가 */}
        <div ref={wrapperRef} className="relative flex gap-2">
          <div className="flex-1 relative">
            <Input
              value={newCategory}
              onChange={e => { setNewCategory(e.target.value); setDropdownOpen(true); }}
              onFocus={() => setDropdownOpen(true)}
              placeholder="카테고리 선택 또는 직접 입력..."
              className="h-8 text-sm"
              onKeyDown={e => {
                if (e.key === "Enter") {
                  if (filteredOptions.length > 0) addCategory(filteredOptions[0]);
                  else if (newCategory.trim()) addCategory(newCategory);
                }
                if (e.key === "Escape") setDropdownOpen(false);
              }}
              data-testid="input-new-category"
            />
            {dropdownOpen && (
              <div className="absolute z-50 top-full left-0 w-full bg-popover border rounded-md shadow-md mt-1 max-h-[200px] overflow-auto">
                {filteredOptions.length > 0 ? (
                  filteredOptions.map(opt => (
                    <div
                      key={opt}
                      className="text-sm px-3 py-1.5 cursor-pointer hover:bg-accent"
                      onMouseDown={e => { e.preventDefault(); addCategory(opt); }}
                    >
                      {opt}
                    </div>
                  ))
                ) : newCategory.trim() ? (
                  <div className="text-sm px-3 py-1.5 text-blue-600 cursor-pointer hover:bg-accent"
                    onMouseDown={e => { e.preventDefault(); addCategory(newCategory); }}>
                    "{newCategory.trim()}" 새로 추가
                  </div>
                ) : (
                  <div className="text-xs px-3 py-2 text-muted-foreground">추가할 카테고리 없음</div>
                )}
              </div>
            )}
          </div>
          <Button variant="outline" size="sm" className="h-8"
            onClick={() => { if (newCategory.trim()) addCategory(newCategory); }}
            data-testid="button-add-category">
            추가
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function GoogleOAuthSettings() {
  const { toast } = useToast();

  const { data: status, isLoading, refetch } = useQuery<{
    hasCredentials: boolean;
    configured: boolean;
  }>({
    queryKey: ["/api/google/oauth/status"],
  });

  const handleConnect = () => {
    window.location.href = "/api/google/oauth/authorize";
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Link2 className="h-4 w-4" />
          구글 연동
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <p className="text-sm font-medium">Google OAuth 상태</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              캘린더, 할일, 주소록 연동에 필요합니다
            </p>
          </div>
          {isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : status?.configured ? (
            <Badge className="bg-green-100 text-green-700 border-0">
              <CheckCircle className="h-3 w-3 mr-1" />연결됨
            </Badge>
          ) : (
            <Badge variant="outline" className="text-muted-foreground">
              <XCircle className="h-3 w-3 mr-1" />미연결
            </Badge>
          )}
        </div>

        <div className="rounded-md bg-muted/40 px-4 py-3 text-xs text-muted-foreground space-y-1">
          <p>• 주소록(People API) 스코프를 새로 추가했다면 재연결이 필요합니다</p>
          <p>• 재연결 후 표시되는 <strong>Refresh Token</strong>을 Railway Variables에 업데이트하세요</p>
          <p>• 기존 캘린더/할일 연동은 재연결 후에도 정상 작동합니다</p>
        </div>

        <Button onClick={handleConnect} variant="outline" className="w-full">
          <RefreshCw className="h-4 w-4 mr-2" />
          구글 재연결 (새 Refresh Token 발급)
        </Button>
      </CardContent>
    </Card>
  );
}

type ContactsPreview = {
  erpContacts: number;
  customers: number;
  vendors: number;
  skippedNoPhoneOrEmail: number;
  toCreate: number;
  toLink: number;
  toUpdate: number;
  unchanged: number;
  notInErpAnymore: number;
  duplicatesInGoogle: number;
  rows: { action: "create" | "link" | "update"; name: string; google: string | null; group: "customer" | "vendor"; phone: string | null; email: string | null }[];
};

type ContactsSyncResult = {
  created: number;
  linked: number;
  updated: number;
  unchanged: number;
  failed: number;
  notInErpAnymore: number;
  skippedNoPhoneOrEmail: number;
  errors: string[];
};

async function fetchJson<T>(method: string, url: string): Promise<T> {
  const res = await fetch(url, { method, credentials: "include" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.message || `요청 실패 (${res.status})`);
  return body as T;
}

function GoogleContactsSync() {
  const { toast } = useToast();
  const [preview, setPreview] = useState<ContactsPreview | null>(null);
  const [result, setResult] = useState<ContactsSyncResult | null>(null);

  const { data: status, isLoading, refetch, isFetching } = useQuery<{ ok: boolean; reason?: string; message: string }>({
    queryKey: ["/api/google/contacts/status"],
    retry: false,
  });

  const previewMutation = useMutation({
    mutationFn: () => fetchJson<ContactsPreview>("GET", "/api/google/contacts/preview"),
    onSuccess: (data) => { setPreview(data); setResult(null); },
    onError: (err: Error) => toast({ title: "미리보기 실패", description: err.message, variant: "destructive" }),
  });

  const syncMutation = useMutation({
    mutationFn: () => fetchJson<ContactsSyncResult>("POST", "/api/google/contacts/sync"),
    onSuccess: (data) => {
      setResult(data);
      setPreview(null);
      toast({
        title: data.failed ? "일부 실패" : "구글 연락처 동기화 완료",
        description: `추가 ${data.created} · 기존 연락처 연결 ${data.linked} · 수정 ${data.updated} · 변경 없음 ${data.unchanged}${data.failed ? ` · 실패 ${data.failed}` : ""}`,
        variant: data.failed ? "destructive" : undefined,
      });
    },
    onError: (err: Error) => toast({ title: "동기화 실패", description: err.message, variant: "destructive" }),
  });

  const ok = status?.ok;
  const pending = preview ? preview.toCreate + preview.toLink + preview.toUpdate : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Users className="h-4 w-4" />
          구글 연락처 동기화
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <p className="text-sm font-medium">ERP → 구글 연락처 (단방향)</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              고객사·거래처 담당자를 "AIM 고객사"/"AIM 거래처" 그룹으로 보냅니다. 이미 구글에 있는 번호·이메일은 그 연락처에 연결하고(이름 유지, 번호·이메일만 보탬), 나머지는 새로 만듭니다. 구글에서 삭제하지는 않습니다.
            </p>
          </div>
          {isLoading || isFetching ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : ok ? (
            <Badge className="bg-green-100 text-green-700 border-0 shrink-0">
              <CheckCircle className="h-3 w-3 mr-1" />사용 가능
            </Badge>
          ) : (
            <Badge variant="outline" className="text-destructive border-destructive/40 shrink-0">
              <XCircle className="h-3 w-3 mr-1" />사용 불가
            </Badge>
          )}
        </div>

        {status && (
          <div className={`rounded-md px-4 py-3 text-xs flex items-start gap-2 ${ok ? "bg-muted/40 text-muted-foreground" : "bg-destructive/10 text-destructive"}`} data-testid="text-google-contacts-status">
            {!ok && <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
            <span className="flex-1">{status.message}</span>
            <button className="underline shrink-0" onClick={() => refetch()}>다시 확인</button>
          </div>
        )}

        {preview && (
          <div className="rounded-md border px-4 py-3 text-sm space-y-2" data-testid="panel-google-contacts-preview">
            <p>
              ERP 연락처 <strong>{preview.erpContacts}</strong>명 (고객사 {preview.customers} · 거래처 {preview.vendors})
            </p>
            <p>
              새로 추가 <strong className="text-blue-600">{preview.toCreate}</strong> · 기존 연락처에 연결 <strong className="text-green-600">{preview.toLink}</strong> · 수정 <strong className="text-amber-600">{preview.toUpdate}</strong> · 변경 없음 {preview.unchanged}
            </p>
            <p className="text-xs text-muted-foreground">
              전화·이메일이 없어 제외 {preview.skippedNoPhoneOrEmail}건
              {preview.notInErpAnymore > 0 && ` · ERP에서 빠진 구글 연락처 ${preview.notInErpAnymore}건(그대로 둠)`}
              {preview.duplicatesInGoogle > 0 && ` · 구글에 중복 ${preview.duplicatesInGoogle}건`}
            </p>
            {preview.rows.length > 0 && (
              <div className="max-h-96 overflow-auto rounded border" data-testid="table-google-contacts-preview">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-muted text-left">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">구분</th>
                      <th className="px-2 py-1.5 font-medium">ERP 이름</th>
                      <th className="px-2 py-1.5 font-medium">구글에 있는 이름</th>
                      <th className="px-2 py-1.5 font-medium">전화</th>
                      <th className="px-2 py-1.5 font-medium">이메일</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((r, i) => (
                      <tr key={i} className="border-t align-top">
                        <td className="px-2 py-1 whitespace-nowrap">
                          <span className={r.action === "create" ? "text-blue-600" : r.action === "link" ? "text-green-600" : "text-amber-600"}>
                            {r.action === "create" ? "추가" : r.action === "link" ? "연결" : "수정"}
                          </span>
                          <span className="text-muted-foreground"> · {r.group === "customer" ? "고객사" : "거래처"}</span>
                        </td>
                        <td className="px-2 py-1">{r.name}</td>
                        <td className="px-2 py-1 text-muted-foreground">{r.google || "-"}</td>
                        <td className="px-2 py-1 whitespace-nowrap">{r.phone || "-"}</td>
                        <td className="px-2 py-1 break-all">{r.email || "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {result && (
          <div className="rounded-md border px-4 py-3 text-sm space-y-1" data-testid="panel-google-contacts-result">
            <p>
              추가 <strong>{result.created}</strong> · 연결 <strong>{result.linked}</strong> · 수정 <strong>{result.updated}</strong> · 변경 없음 {result.unchanged}
              {result.failed > 0 && <> · <span className="text-destructive">실패 {result.failed}</span></>}
            </p>
            {result.errors.map((e, i) => <p key={i} className="text-xs text-destructive">{e}</p>)}
          </div>
        )}

        <div className="flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            disabled={!ok || previewMutation.isPending || syncMutation.isPending}
            onClick={() => previewMutation.mutate()}
            data-testid="button-google-contacts-preview"
          >
            {previewMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}
            미리보기
          </Button>
          <Button
            className="flex-1"
            disabled={!ok || !preview || pending === 0 || syncMutation.isPending}
            onClick={() => syncMutation.mutate()}
            data-testid="button-google-contacts-sync"
          >
            {syncMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
            {syncMutation.isPending ? "보내는 중..." : preview ? `구글로 보내기 (${pending}건)` : "구글로 보내기"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function TelegramSettings() {
  const { toast } = useToast();

  const { data: status, isLoading, refetch } = useQuery<{
    configured: boolean;
    hasChatId: boolean;
    botName: string | null;
    botOk: boolean;
  }>({
    queryKey: ["/api/telegram/status"],
  });

  const detectMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/telegram/detect-chat");
      return res.json();
    },
    onSuccess: (data: any) => {
      if (data.found) {
        toast({ title: "Chat ID 감지 완료", description: `그룹: ${data.title} (${data.chatId})` });
        refetch();
      } else {
        toast({ title: "감지 실패", description: data.message, variant: "destructive" });
      }
    },
    onError: (err: Error) => {
      toast({ title: "감지 실패", description: err.message, variant: "destructive" });
    },
  });

  const testMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/telegram/test");
      return res.json();
    },
    onSuccess: (data: any) => {
      if (data.ok) {
        toast({ title: "전송 성공", description: "텔레그램으로 테스트 메시지가 전송되었습니다." });
      } else {
        toast({ title: "전송 실패", description: "메시지 전송에 실패했습니다.", variant: "destructive" });
      }
    },
    onError: (err: Error) => {
      toast({ title: "전송 실패", description: err.message, variant: "destructive" });
    },
  });

  if (isLoading) {
    return <Skeleton className="h-64 w-full" />;
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Send className="h-4 w-4" />
            텔레그램 알림 설정
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
            {status?.configured ? (
              status?.botOk ? (
                <CheckCircle className="h-5 w-5 text-green-500 shrink-0" />
              ) : (
                <XCircle className="h-5 w-5 text-red-500 shrink-0" />
              )
            ) : (
              <XCircle className="h-5 w-5 text-muted-foreground shrink-0" />
            )}
            <div>
              <p className="text-sm font-medium" data-testid="text-telegram-status">
                {!status?.configured
                  ? "봇 토큰이 설정되지 않았습니다"
                  : status.botOk
                    ? `봇 연결됨: @${status.botName}`
                    : "봇 연결 실패"}
              </p>
              <p className="text-xs text-muted-foreground">
                {!status?.configured
                  ? "환경변수 TELEGRAM_BOT_TOKEN을 설정해주세요"
                  : status.hasChatId
                    ? "Chat ID가 설정되어 알림이 활성화되어 있습니다"
                    : "Chat ID를 감지하여 알림을 활성화하세요"}
              </p>
            </div>
          </div>

          {status?.configured && !status?.hasChatId && (
            <div className="space-y-3 p-4 border rounded-lg">
              <p className="text-sm font-medium">Chat ID 자동 감지</p>
              <ol className="text-xs text-muted-foreground space-y-1 list-decimal list-inside">
                <li>텔레그램에서 봇을 그룹 채팅에 추가하세요</li>
                <li>그룹에서 아무 메시지나 보내세요</li>
                <li>아래 버튼을 눌러 Chat ID를 자동 감지하세요</li>
              </ol>
              <Button
                variant="outline"
                size="sm"
                onClick={() => detectMutation.mutate()}
                disabled={detectMutation.isPending}
                data-testid="button-detect-chat-id"
              >
                {detectMutation.isPending ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <Send className="h-4 w-4 mr-1" />
                )}
                Chat ID 감지
              </Button>
            </div>
          )}

          {status?.configured && status?.hasChatId && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => testMutation.mutate()}
              disabled={testMutation.isPending}
              data-testid="button-test-telegram"
            >
              {testMutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : (
                <Send className="h-4 w-4 mr-1" />
              )}
              테스트 메시지 전송
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">알림 대상 이벤트</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="text-sm space-y-1.5 text-muted-foreground">
            <li>📋 인콰이어리 등록 / 상태 변경</li>
            <li>🏗 프로젝트 전환 / 상태 변경</li>
            <li>💰 결제 완료</li>
            <li>✅ 할일 추가 / 완료 (영업·프로젝트·구매발주·경영지원)</li>
            <li>📅 일정 추가 / 완료 (영업·프로젝트·구매발주·경영지원)</li>
          </ul>
        </CardContent>
      </Card>

      {!status?.configured && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">설정 방법</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="text-sm space-y-2 text-muted-foreground list-decimal list-inside">
              <li>텔레그램에서 <span className="font-mono text-xs">@BotFather</span>에게 <span className="font-mono text-xs">/newbot</span> 명령을 보내 봇을 생성하세요</li>
              <li>받은 봇 토큰을 환경변수 <span className="font-mono text-xs">TELEGRAM_BOT_TOKEN</span>에 설정하세요</li>
              <li>봇을 팀 그룹 채팅에 추가하세요</li>
              <li>그룹에서 메시지를 보낸 후 이 페이지에서 Chat ID를 감지하세요</li>
            </ol>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

interface InvoiceMatchGroup {
  companyName: string;
  invoiceCount: number;
  totalAmount: number;
  candidates: { id: string; projectNumber: string | null; customerName: string | null; year: number | null; description: string | null }[];
}

interface InvoiceMatchPreview {
  groups: InvoiceMatchGroup[];
  totalUnlinked: number;
}

function AdminToolsSettings() {
  const { toast } = useToast();
  const [previewData, setPreviewData] = useState<InvoiceMatchPreview | null>(null);
  const [selectedMappings, setSelectedMappings] = useState<Record<string, string>>({});
  const [autoMatchResult, setAutoMatchResult] = useState<{ matched: number; alreadyLinked: number; unmatchedCount: number; unmatched: string[] } | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const autoMatchMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/projects/auto-match-customers");
      return res.json();
    },
    onSuccess: (data: any) => {
      setAutoMatchResult(data);
      toast({ title: "자동 매칭 완료", description: data.message });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    },
    onError: (err: Error) => {
      toast({ title: "오류", description: err.message, variant: "destructive" });
    },
  });

  const previewMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/invoice-match-preview", { credentials: "include" });
      if (!res.ok) throw new Error("미리보기 로드 실패");
      return res.json() as Promise<InvoiceMatchPreview>;
    },
    onSuccess: (data) => {
      setPreviewData(data);
      const autoMap: Record<string, string> = {};
      for (const g of data.groups) {
        if (g.candidates.length === 1) {
          autoMap[g.companyName] = g.candidates[0].id;
        }
      }
      setSelectedMappings(autoMap);
      toast({ title: "미리보기 로드 완료", description: `미연결 계산서 ${data.totalUnlinked}건 확인됨` });
    },
    onError: (err: Error) => {
      toast({ title: "오류", description: err.message, variant: "destructive" });
    },
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      const mappings = Object.entries(selectedMappings)
        .filter(([, projectId]) => !!projectId && projectId !== "none")
        .map(([companyName, projectId]) => ({ companyName, projectId }));
      if (mappings.length === 0) throw new Error("연결할 항목이 없습니다");
      const res = await apiRequest("POST", "/api/admin/retroactive-invoice-match", { mappings });
      return res.json();
    },
    onSuccess: (data: any) => {
      toast({ title: "연결 완료", description: data.message });
      queryClient.invalidateQueries({ queryKey: ["/api/sales-invoices"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      previewMutation.mutate();
    },
    onError: (err: Error) => {
      toast({ title: "오류", description: err.message, variant: "destructive" });
    },
  });

  const fmtComma = (n: number) => n.toLocaleString("ko-KR");
  const selectedCount = Object.values(selectedMappings).filter(v => !!v && v !== "none").length;

  const toggleGroup = (name: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  return (
    <div className="space-y-6 pb-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Link2 className="h-4 w-4" />
            1단계: 프로젝트 ↔ 거래처 자동 연결
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            프로젝트의 거래처명과 거래처 목록의 상호명을 비교하여 동일한 경우 자동으로 연결합니다.
            이 단계를 먼저 실행하면 2단계에서 더 정확한 후보가 제안됩니다.
          </p>
          <Button
            variant="outline"
            onClick={() => autoMatchMutation.mutate()}
            disabled={autoMatchMutation.isPending}
            data-testid="button-auto-match-customers"
          >
            {autoMatchMutation.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4 mr-2" />
            )}
            프로젝트-거래처 자동 연결 실행
          </Button>
          {autoMatchResult && (
            <div className="rounded-lg border p-3 space-y-1 bg-muted/30">
              <p className="text-sm font-medium">실행 결과</p>
              <div className="flex flex-wrap gap-3 text-sm">
                <span className="text-green-600 dark:text-green-400">신규 연결: <strong>{autoMatchResult.matched}건</strong></span>
                <span className="text-muted-foreground">기연결: {autoMatchResult.alreadyLinked}건</span>
                <span className="text-orange-600 dark:text-orange-400">미매칭: {autoMatchResult.unmatchedCount}건</span>
              </div>
              {autoMatchResult.unmatched.length > 0 && (
                <div className="mt-2">
                  <p className="text-xs text-muted-foreground mb-1">미매칭 거래처명:</p>
                  <div className="flex flex-wrap gap-1">
                    {autoMatchResult.unmatched.map(name => (
                      <Badge key={name} variant="outline" className="text-xs">{name}</Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4" />
            2단계: 미연결 계산서 소급 연결
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            발행은 됐지만 프로젝트에 연결되지 않은 계산서를 거래처명 기준으로 그룹화하고, 각 그룹에 연결할 프로젝트를 지정합니다.
            후보가 1건인 경우 자동 선택됩니다.
          </p>
          <Button
            variant="outline"
            onClick={() => previewMutation.mutate()}
            disabled={previewMutation.isPending}
            data-testid="button-load-invoice-preview"
          >
            {previewMutation.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4 mr-2" />
            )}
            미연결 계산서 현황 불러오기
          </Button>

          {previewData && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium" data-testid="text-unlinked-total">
                  미연결 계산서 총 <strong>{previewData.totalUnlinked}건</strong> ({previewData.groups.length}개 거래처)
                </p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{selectedCount}개 거래처 선택됨</span>
                  <Button
                    size="sm"
                    onClick={() => applyMutation.mutate()}
                    disabled={applyMutation.isPending || selectedCount === 0}
                    data-testid="button-apply-invoice-match"
                  >
                    {applyMutation.isPending ? (
                      <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                    ) : (
                      <Link2 className="h-3 w-3 mr-1" />
                    )}
                    선택 항목 일괄 연결
                  </Button>
                </div>
              </div>

              {previewData.totalUnlinked === 0 ? (
                <div className="text-center py-6 text-sm text-muted-foreground" data-testid="text-all-linked">
                  <CheckCircle className="h-8 w-8 mx-auto mb-2 text-green-500" />
                  모든 발행 계산서가 프로젝트에 연결되어 있습니다.
                </div>
              ) : (
                <div className="border rounded-lg overflow-hidden divide-y" data-testid="invoice-match-groups">
                  {previewData.groups.map(group => {
                    const isExpanded = expandedGroups.has(group.companyName);
                    const selectedProjectId = selectedMappings[group.companyName] || "";
                    return (
                      <div key={group.companyName} className="bg-card" data-testid={`group-${group.companyName}`}>
                        <div className="flex items-center gap-2 px-3 py-2">
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() => toggleGroup(group.companyName)}
                            data-testid={`toggle-group-${group.companyName}`}
                          >
                            {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          </button>
                          <span className="text-sm font-medium flex-1 truncate" data-testid={`text-group-company-${group.companyName}`}>{group.companyName}</span>
                          <Badge variant="secondary" className="text-xs shrink-0" data-testid={`badge-count-${group.companyName}`}>
                            {group.invoiceCount}건 / {fmtComma(group.totalAmount)}원
                          </Badge>
                          <div className="w-56 shrink-0">
                            {group.candidates.length === 0 ? (
                              <span className="text-xs text-muted-foreground px-2" data-testid={`text-no-candidate-${group.companyName}`}>후보 없음</span>
                            ) : (
                              <Select
                                value={selectedProjectId}
                                onValueChange={v => setSelectedMappings(prev => ({ ...prev, [group.companyName]: v }))}
                              >
                                <SelectTrigger className="h-7 text-xs" data-testid={`trigger-select-project-${group.companyName}`}>
                                  <SelectValue placeholder="프로젝트 선택..." />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="none">선택 안 함</SelectItem>
                                  {group.candidates.map(c => (
                                    <SelectItem key={c.id} value={c.id}>
                                      {c.projectNumber} {c.customerName}{c.description ? ` - ${c.description}` : ""} {c.year ? `(${c.year})` : ""}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </div>
                        </div>
                        {isExpanded && (
                          <div className="px-8 pb-2 space-y-0.5 bg-muted/20">
                            {group.candidates.length === 0 ? (
                              <p className="text-xs text-muted-foreground py-1">
                                거래처명과 일치하는 프로젝트가 없습니다. 프로젝트에서 직접 연결하거나 거래처명을 확인하세요.
                              </p>
                            ) : (
                              <p className="text-xs text-muted-foreground py-1">
                                후보 프로젝트 {group.candidates.length}건: {group.candidates.map(c => `${c.projectNumber || "-"} ${c.customerName || ""}`).join(", ")}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

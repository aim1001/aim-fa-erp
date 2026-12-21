// ERP → 구글 연락처(People API) 단방향 동기화
//
// - 대상: 고객사 담당자(companies), 고객사 관리 담당자(customers.mgmt*), 거래처 담당자(vendors.contact*, vendor_contacts)
// - 구글 쪽 연락처는 clientData(aimErpKey/aimErpHash)로 ERP 연락처와 짝을 맞춘다 → DB 스키마 변경 없음
// - 키 = 휴대폰 번호(없으면 사무실 번호+이름, 그것도 없으면 이메일). 같은 휴대폰이 여러 곳에 있으면 한 연락처로 합친다
// - ERP 내용이 바뀐 연락처만 덮어쓴다(해시 비교). 휴대폰에서 고친 연락처도 ERP가 안 바뀌면 그대로 둔다
// - 구글에서 삭제하지 않는다. ERP에서 빠진 연락처는 "더 이상 ERP에 없음"으로 개수만 보고한다

import { google, type people_v1 } from "googleapis";
import { createHash } from "crypto";
import { getOAuth2Client, isGoogleOAuthConfigured } from "./google-auth";
import { db } from "./db";
import { companies, customers, vendors, vendorContacts } from "@shared/schema";

const KEY_FIELD = "aimErpKey";
const HASH_FIELD = "aimErpHash";
const GROUP_NAMES = { customer: "AIM 고객사", vendor: "AIM 거래처" } as const;
type GroupKind = keyof typeof GROUP_NAMES;

const BATCH_SIZE = 200; // batchCreateContacts / batchUpdateContacts 한도
const MODE_FIELD = "aimErpMode"; // "linked" = 기존 연락처에 연결한 것
const FULL_UPDATE_MASK = "names,phoneNumbers,emailAddresses,organizations,clientData,memberships";
const MERGE_UPDATE_MASK = "phoneNumbers,emailAddresses,organizations,clientData,memberships";

interface Entry {
  key: string;
  name: string;
  companies: string[];
  department: string | null;
  title: string | null;
  phones: { value: string; mobile: boolean }[];
  emails: string[];
  group: GroupKind;
}

interface Existing {
  resourceName: string;
  etag: string;
  hash: string | null;
  // true = 원래 사용자가 만든 연락처에 ERP 표시만 붙인 것 → 이름은 건드리지 않고 번호·이메일만 보탠다
  linked: boolean;
  googleName: string;
  memberships: string[];
  otherClientData: { key: string; value: string }[];
  phoneNumbers: people_v1.Schema$PhoneNumber[];
  emailAddresses: people_v1.Schema$EmailAddress[];
  organizations: people_v1.Schema$Organization[];
}

// ---------- 정규화 ----------

function clean(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

function phoneDigits(raw: string): string {
  const s = raw.trim();
  let d = s.replace(/\D/g, "");
  if (s.startsWith("+82") || (d.startsWith("82") && d.length >= 11 && d.length <= 12)) {
    d = "0" + d.slice(2);
  }
  return d;
}

function isMobile(digits: string): boolean {
  return /^01[016789]\d{7,8}$/.test(digits);
}

// 표시용 회사명: (주)/㈜/주식회사 등만 떼고 띄어쓰기는 유지
function displayCompany(name: string | null | undefined): string {
  let s = clean(name);
  s = s.replace(/[（(]\s*(주식회사|주|유|재|사|유한)\s*[）)]/g, "");
  s = s.replace(/㈜/g, "");
  s = s.replace(/주식회사|유한책임회사|유한회사/g, "");
  return clean(s);
}

function splitPhones(...raws: (string | null | undefined)[]): { value: string; digits: string; mobile: boolean }[] {
  const out: { value: string; digits: string; mobile: boolean }[] = [];
  for (const raw of raws) {
    for (const part of clean(raw).split(/[,/;]|\s{2,}/)) {
      const value = clean(part);
      const digits = phoneDigits(value);
      if (digits.length < 7) continue;
      if (out.some(p => p.digits === digits)) continue;
      out.push({ value, digits, mobile: isMobile(digits) });
    }
  }
  return out;
}

function splitEmails(...raws: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const raw of raws) {
    for (const part of clean(raw).split(/[,;\s]+/)) {
      const e = part.trim().toLowerCase();
      if (e.includes("@") && !out.includes(e)) out.push(e);
    }
  }
  return out;
}

// ---------- ERP 연락처 수집 ----------

export async function collectErpContacts(): Promise<{ entries: Entry[]; skipped: number }> {
  const [companyRows, customerRows, vendorRows, vendorContactRows] = await Promise.all([
    db.select().from(companies),
    db.select().from(customers),
    db.select().from(vendors),
    db.select().from(vendorContacts),
  ]);
  // 행 순서가 실행마다 달라지면 합쳐진 번호·이메일 순서가 바뀌어 해시가 흔들린다 → id로 고정
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  companyRows.sort(byId);
  customerRows.sort(byId);
  vendorRows.sort(byId);
  vendorContactRows.sort(byId);
  const customerById = new Map(customerRows.map(c => [c.id, c]));
  const vendorById = new Map(vendorRows.map(v => [v.id, v]));

  const byKey = new Map<string, Entry>();
  let skipped = 0;

  const add = (raw: {
    name: string | null | undefined;
    company: string | null | undefined;
    department?: string | null;
    title?: string | null;
    phones: (string | null | undefined)[];
    emails: (string | null | undefined)[];
    group: GroupKind;
  }) => {
    const name = clean(raw.name);
    if (!name) return;
    const phones = splitPhones(...raw.phones);
    const emails = splitEmails(...raw.emails);
    const mobile = phones.find(p => p.mobile);
    let key: string;
    if (mobile) key = `tel:${mobile.digits}`;
    else if (phones[0]) key = `tel:${phones[0].digits}|${name.replace(/\s+/g, "")}`;
    else if (emails[0]) key = `mail:${emails[0]}`;
    else { skipped++; return; }

    const company = displayCompany(raw.company);
    const existing = byKey.get(key);
    if (existing) {
      if (company && !existing.companies.includes(company)) existing.companies.push(company);
      for (const p of phones) if (!existing.phones.some(q => phoneDigits(q.value) === p.digits)) existing.phones.push({ value: p.value, mobile: p.mobile });
      for (const e of emails) if (!existing.emails.includes(e)) existing.emails.push(e);
      existing.department ||= clean(raw.department) || null;
      existing.title ||= clean(raw.title) || null;
      return;
    }
    byKey.set(key, {
      key,
      name,
      companies: company ? [company] : [],
      department: clean(raw.department) || null,
      title: clean(raw.title) || null,
      phones: phones.sort((a, b) => Number(b.mobile) - Number(a.mobile)).map(p => ({ value: p.value, mobile: p.mobile })),
      emails,
      group: raw.group,
    });
  };

  // 고객사 담당자 (인콰이어리 연락처)
  for (const c of companyRows) {
    const cust = c.customerId ? customerById.get(c.customerId) : undefined;
    add({
      name: c.contactName,
      company: cust?.companyName || c.companyName,
      department: c.department,
      title: c.position,
      phones: [c.phone],
      emails: [c.email],
      group: "customer",
    });
  }
  // 고객사 관리(회계) 담당자
  for (const cust of customerRows) {
    add({
      name: cust.mgmtContactName,
      company: cust.companyName,
      department: cust.mgmtDepartment,
      phones: [cust.mgmtMobile, cust.mgmtPhone],
      emails: [cust.mgmtEmail],
      group: "customer",
    });
  }
  // 거래처 대표 담당자
  for (const v of vendorRows) {
    add({ name: v.contactName, company: v.companyName, phones: [v.contactPhone], emails: [v.contactEmail], group: "vendor" });
  }
  // 거래처 추가 담당자
  for (const vc of vendorContactRows) {
    const v = vendorById.get(vc.vendorId);
    add({ name: vc.name, company: v?.companyName, phones: [vc.phone], emails: [vc.email], group: "vendor" });
  }

  return { entries: Array.from(byKey.values()), skipped };
}

// ---------- 구글 연락처 형태로 변환 ----------

function displayName(e: Entry): string {
  const company = e.companies[0];
  if (!company) return e.name;
  const squash = (s: string) => s.replace(/\s+/g, "");
  if (squash(e.name).includes(squash(company)) || squash(company).includes(squash(e.name))) return e.name;
  return `${company} ${e.name}`;
}

function desiredFields(e: Entry): people_v1.Schema$Person {
  return {
    names: [{ givenName: displayName(e) }],
    phoneNumbers: e.phones.map(p => ({ value: p.value, type: p.mobile ? "mobile" : "work" })),
    emailAddresses: e.emails.map(value => ({ value, type: "work" })),
    organizations: (e.companies.length ? e.companies : [""]).map((name, i) => ({
      name: name || undefined,
      department: i === 0 ? e.department || undefined : undefined,
      title: i === 0 ? e.title || undefined : undefined,
      type: "work",
    })).filter(o => o.name || o.department || o.title),
  };
}

function hashOf(e: Entry): string {
  return createHash("sha1").update(JSON.stringify({ g: e.group, f: desiredFields(e) })).digest("hex").slice(0, 16);
}

// ---------- People API ----------

async function getPeopleClient() {
  if (!isGoogleOAuthConfigured()) {
    throw new GoogleContactsError("not_configured", "구글 연동이 설정되지 않았습니다 (GOOGLE_REFRESH_TOKEN 없음).");
  }
  const auth = await getOAuth2Client();
  return google.people({ version: "v1", auth });
}

export class GoogleContactsError extends Error {
  constructor(public reason: string, message: string, public detail?: string) {
    super(message);
  }
}

export function explainGoogleError(err: any): GoogleContactsError {
  if (err instanceof GoogleContactsError) return err;
  const data = err?.response?.data;
  const apiErr = data?.error;
  const raw: string = (typeof apiErr === "object" ? apiErr?.message : undefined) || data?.error_description || err?.message || String(err);
  const reasons: string[] = (apiErr?.details || []).map((d: any) => d?.reason).filter(Boolean);
  if (reasons.includes("SERVICE_DISABLED") || /has not been used|is disabled/i.test(raw)) {
    return new GoogleContactsError(
      "api_disabled",
      "구글 클라우드 프로젝트에서 People API가 꺼져 있습니다. 'API 및 서비스 → 라이브러리'에서 Google People API를 사용 설정하세요. (켠 뒤 반영까지 몇 분 걸릴 수 있음)",
      raw,
    );
  }
  if (reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || /insufficient.*scope/i.test(raw)) {
    return new GoogleContactsError(
      "scope_missing",
      "현재 토큰에 연락처 권한이 없습니다. 구글 재연결 후 새 토큰을 Railway GOOGLE_REFRESH_TOKEN에 넣으세요.",
      raw,
    );
  }
  if (apiErr === "invalid_grant" || /invalid_grant/.test(raw)) {
    return new GoogleContactsError("invalid_grant", "구글 토큰이 만료되었거나 취소되었습니다. 구글 재연결이 필요합니다.", raw);
  }
  if (err?.response?.status === 429 || reasons.includes("RATE_LIMIT_EXCEEDED")) {
    return new GoogleContactsError("rate_limited", "구글 요청 한도에 걸렸습니다. 1~2분 뒤 다시 시도하세요.", raw);
  }
  return new GoogleContactsError("unknown", `구글 연락처 요청 실패: ${raw}`, raw);
}

export async function checkContactsAccess(): Promise<{ ok: boolean; reason?: string; message: string; detail?: string }> {
  try {
    const people = await getPeopleClient();
    const res = await people.people.connections.list({ resourceName: "people/me", pageSize: 1, personFields: "names" });
    return { ok: true, message: `연결됨 (구글 연락처 ${res.data.totalPeople ?? res.data.totalItems ?? 0}개)` };
  } catch (err) {
    const e = explainGoogleError(err);
    return { ok: false, reason: e.reason, message: e.message, detail: e.detail };
  }
}


function googleDisplayName(p: people_v1.Schema$Person): string {
  const n = p.names?.[0];
  return clean(n?.displayName || [n?.familyName, n?.givenName].filter(Boolean).join(" ")) || "(이름 없음)";
}

async function listGoogleContacts(people: people_v1.People) {
  const tagged = new Map<string, Existing>();
  // 아직 ERP 표시가 없는(사용자가 직접 만든) 연락처 — 번호·이메일로 찾아 연결한다
  const untaggedByPhone = new Map<string, Existing>();
  const untaggedByEmail = new Map<string, Existing>();
  let duplicates = 0;
  let pageToken: string | undefined;
  do {
    const res = await people.people.connections.list({
      resourceName: "people/me",
      pageSize: 1000,
      pageToken,
      personFields: "names,clientData,memberships,phoneNumbers,emailAddresses,organizations",
    });
    for (const p of res.data.connections || []) {
      if (!p.resourceName || !p.etag) continue;
      const cd = p.clientData || [];
      const key = cd.find(d => d.key === KEY_FIELD)?.value;
      const ex: Existing = {
        resourceName: p.resourceName,
        etag: p.etag,
        hash: cd.find(d => d.key === HASH_FIELD)?.value ?? null,
        linked: cd.find(d => d.key === MODE_FIELD)?.value === "linked",
        googleName: googleDisplayName(p),
        memberships: (p.memberships || [])
          .map(m => m.contactGroupMembership?.contactGroupResourceName)
          .filter((x): x is string => !!x),
        otherClientData: cd
          .filter(d => d.key && d.value != null && d.key !== KEY_FIELD && d.key !== HASH_FIELD && d.key !== MODE_FIELD)
          .map(d => ({ key: d.key!, value: d.value! })),
        phoneNumbers: p.phoneNumbers || [],
        emailAddresses: p.emailAddresses || [],
        organizations: p.organizations || [],
      };
      if (key) {
        if (tagged.has(key)) { duplicates++; continue; }
        tagged.set(key, ex);
        continue;
      }
      for (const ph of ex.phoneNumbers) {
        const d = phoneDigits(ph.canonicalForm || ph.value || "");
        if (d.length >= 7 && !untaggedByPhone.has(d)) untaggedByPhone.set(d, ex);
      }
      for (const em of ex.emailAddresses) {
        const e = clean(em.value).toLowerCase();
        if (e && !untaggedByEmail.has(e)) untaggedByEmail.set(e, ex);
      }
    }
    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);
  return { tagged, untaggedByPhone, untaggedByEmail, duplicates };
}

async function ensureGroups(people: people_v1.People, create: boolean): Promise<Record<GroupKind, string | null>> {
  const res = await people.contactGroups.list({ pageSize: 1000, groupFields: "name,groupType" });
  const groups = res.data.contactGroups || [];
  const out: Record<GroupKind, string | null> = { customer: null, vendor: null };
  for (const kind of Object.keys(GROUP_NAMES) as GroupKind[]) {
    const name = GROUP_NAMES[kind];
    const found = groups.find(g => g.name === name && g.groupType === "USER_CONTACT_GROUP");
    if (found?.resourceName) out[kind] = found.resourceName;
    else if (create) {
      const created = await people.contactGroups.create({ requestBody: { contactGroup: { name } } });
      out[kind] = created.data.resourceName || null;
    }
  }
  return out;
}

// 방금 만든/연결한 연락처가 목록 조회에 늦게 잡혀(구글 쪽 지연) 다시 실행 시 중복 생성되는 것을 막는다
const recentlyTouched = new Map<string, number>();
const RECENT_TTL_MS = 15 * 60 * 1000;
let running = false;

function pruneRecent() {
  const now = Date.now();
  recentlyTouched.forEach((t, k) => {
    if (now - t > RECENT_TTL_MS) recentlyTouched.delete(k);
  });
}

interface Pair { entry: Entry; existing: Existing }

interface Plan {
  entries: Entry[];
  skipped: number;
  creates: Entry[];
  links: Pair[];        // 기존 연락처에 연결 (이름 유지, 번호·이메일 보탬)
  fullUpdates: Pair[];  // ERP가 만든 연락처, ERP 내용 바뀜 → 덮어씀
  mergeUpdates: Pair[]; // 연결된 연락처, ERP 내용 바뀜 → 번호·이메일만 보탬
  unchanged: number;
  stale: number;
  duplicates: number;
}

async function buildPlan(people: people_v1.People): Promise<Plan> {
  pruneRecent();
  const { entries, skipped } = await collectErpContacts();
  const { tagged, untaggedByPhone, untaggedByEmail, duplicates } = await listGoogleContacts(people);
  const plan: Plan = { entries, skipped, creates: [], links: [], fullUpdates: [], mergeUpdates: [], unchanged: 0, stale: 0, duplicates };
  const usedForLink = new Set<string>();
  const erpKeys = new Set<string>();
  for (const e of entries) {
    erpKeys.add(e.key);
    const ex = tagged.get(e.key);
    if (ex) {
      if (ex.hash === hashOf(e)) plan.unchanged++;
      else (ex.linked ? plan.mergeUpdates : plan.fullUpdates).push({ entry: e, existing: ex });
      continue;
    }
    if (recentlyTouched.has(e.key)) { plan.unchanged++; continue; }
    let match: Existing | undefined;
    for (const p of e.phones) {
      const m = untaggedByPhone.get(phoneDigits(p.value));
      if (m && !usedForLink.has(m.resourceName)) { match = m; break; }
    }
    if (!match) {
      for (const em of e.emails) {
        const m = untaggedByEmail.get(em);
        if (m && !usedForLink.has(m.resourceName)) { match = m; break; }
      }
    }
    if (match) {
      usedForLink.add(match.resourceName);
      plan.links.push({ entry: e, existing: match });
    } else {
      plan.creates.push(e);
    }
  }
  tagged.forEach((_v, k) => {
    if (!erpKeys.has(k)) plan.stale++;
  });
  return plan;
}

type PreviewRow = { action: "create" | "link" | "update"; name: string; google: string | null; group: GroupKind; phone: string | null; email: string | null };

function row(action: PreviewRow["action"], e: Entry, google: string | null = null): PreviewRow {
  return { action, name: displayName(e), google, group: e.group, phone: e.phones.map(p => p.value).join(", ") || null, email: e.emails.join(", ") || null };
}

export async function previewContactsSync() {
  let plan: Plan;
  try {
    const people = await getPeopleClient();
    plan = await buildPlan(people);
  } catch (err) {
    throw explainGoogleError(err);
  }
  return {
    erpContacts: plan.entries.length,
    customers: plan.entries.filter(e => e.group === "customer").length,
    vendors: plan.entries.filter(e => e.group === "vendor").length,
    skippedNoPhoneOrEmail: plan.skipped,
    toCreate: plan.creates.length,
    toLink: plan.links.length,
    toUpdate: plan.fullUpdates.length + plan.mergeUpdates.length,
    unchanged: plan.unchanged,
    notInErpAnymore: plan.stale,
    duplicatesInGoogle: plan.duplicates,
    rows: [
      ...plan.creates.map(e => row("create", e)),
      ...plan.links.map(l => row("link", l.entry, l.existing.googleName)),
      ...[...plan.fullUpdates, ...plan.mergeUpdates].map(u => row("update", u.entry, u.existing.googleName)),
    ],
  };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// 기존 값 + ERP 값 (중복 제거) — 사용자가 넣은 번호·이메일은 지우지 않는다
function mergedFields(entry: Entry, ex: Existing): people_v1.Schema$Person {
  const want = desiredFields(entry);
  const phoneNumbers: people_v1.Schema$PhoneNumber[] = ex.phoneNumbers.map(p => ({ value: p.value, type: p.type }));
  const haveDigits = new Set(ex.phoneNumbers.map(p => phoneDigits(p.canonicalForm || p.value || "")));
  for (const p of want.phoneNumbers || []) {
    const d = phoneDigits(p.value || "");
    if (!haveDigits.has(d)) { phoneNumbers.push(p); haveDigits.add(d); }
  }
  const emailAddresses: people_v1.Schema$EmailAddress[] = ex.emailAddresses.map(e => ({ value: e.value, type: e.type }));
  const haveEmails = new Set(ex.emailAddresses.map(e => clean(e.value).toLowerCase()));
  for (const e of want.emailAddresses || []) {
    const v = clean(e.value).toLowerCase();
    if (!haveEmails.has(v)) { emailAddresses.push(e); haveEmails.add(v); }
  }
  const organizations = ex.organizations.length
    ? ex.organizations.map(o => ({ name: o.name, department: o.department, title: o.title, type: o.type }))
    : want.organizations;
  return { phoneNumbers, emailAddresses, organizations };
}

export async function runContactsSync() {
  if (running) throw new GoogleContactsError("busy", "연락처 동기화가 이미 진행 중입니다.");
  running = true;
  const result = {
    created: 0, linked: 0, updated: 0, unchanged: 0, failed: 0,
    notInErpAnymore: 0, skippedNoPhoneOrEmail: 0, errors: [] as string[],
  };
  try {
    const people = await getPeopleClient();
    const plan = await buildPlan(people);
    result.unchanged = plan.unchanged;
    result.notInErpAnymore = plan.stale;
    result.skippedNoPhoneOrEmail = plan.skipped;
    if (!plan.creates.length && !plan.links.length && !plan.fullUpdates.length && !plan.mergeUpdates.length) return result;

    const groups = await ensureGroups(people, true);
    const membershipsFor = (e: Entry, keep: string[] = []) => {
      const names = new Set<string>(keep);
      names.add("contactGroups/myContacts");
      const g = groups[e.group];
      if (g) names.add(g);
      return Array.from(names).map(contactGroupResourceName => ({ contactGroupMembership: { contactGroupResourceName } }));
    };
    const clientDataFor = (e: Entry, linked: boolean, other: { key: string; value: string }[] = []) => [
      ...other,
      { key: KEY_FIELD, value: e.key },
      { key: HASH_FIELD, value: hashOf(e) },
      ...(linked ? [{ key: MODE_FIELD, value: "linked" }] : []),
    ];
    const markTouched = (keys: string[]) => {
      const now = Date.now();
      for (const k of keys) recentlyTouched.set(k, now);
    };

    // 새로 만들기 (같은 사용자에 대한 변경 요청은 순차로 보내야 함)
    for (let i = 0; i < plan.creates.length; i += BATCH_SIZE) {
      const chunk = plan.creates.slice(i, i + BATCH_SIZE);
      try {
        const res = await people.people.batchCreateContacts({
          requestBody: {
            readMask: "names,clientData",
            contacts: chunk.map(e => ({
              contactPerson: { ...desiredFields(e), clientData: clientDataFor(e, false), memberships: membershipsFor(e) },
            })),
          },
        });
        const createdKeys = (res.data.createdPeople || [])
          .map(c => c.person?.clientData?.find(d => d.key === KEY_FIELD)?.value)
          .filter((k): k is string => !!k);
        markTouched(createdKeys);
        result.created += createdKeys.length;
        result.failed += chunk.length - createdKeys.length;
      } catch (err) {
        result.failed += chunk.length;
        result.errors.push(explainGoogleError(err).message);
      }
      await sleep(1000);
    }

    // 수정 — 덮어쓰기(ERP가 만든 것)와 보태기(기존 연락처 연결)는 updateMask가 달라 따로 보낸다
    const runUpdates = async (pairs: Pair[], mode: "full" | "merge", counter: "updated" | "linked") => {
      for (let i = 0; i < pairs.length; i += BATCH_SIZE) {
        const chunk = pairs.slice(i, i + BATCH_SIZE);
        const contacts: Record<string, people_v1.Schema$Person> = {};
        for (const { entry, existing } of chunk) {
          contacts[existing.resourceName] = {
            ...(mode === "full" ? desiredFields(entry) : mergedFields(entry, existing)),
            etag: existing.etag,
            clientData: clientDataFor(entry, mode === "merge", existing.otherClientData),
            memberships: membershipsFor(entry, existing.memberships),
          };
        }
        try {
          const res = await people.people.batchUpdateContacts({
            requestBody: {
              contacts,
              updateMask: mode === "full" ? FULL_UPDATE_MASK : MERGE_UPDATE_MASK,
              readMask: "names",
            },
          });
          const n = Object.keys(res.data.updateResult || {}).length;
          markTouched(chunk.map(c => c.entry.key));
          result[counter] += n;
          result.failed += chunk.length - n;
        } catch (err) {
          result.failed += chunk.length;
          result.errors.push(explainGoogleError(err).message);
        }
        await sleep(1000);
      }
    };
    await runUpdates(plan.links, "merge", "linked");
    await runUpdates(plan.fullUpdates, "full", "updated");
    await runUpdates(plan.mergeUpdates, "merge", "updated");
    return result;
  } catch (err) {
    throw explainGoogleError(err);
  } finally {
    running = false;
  }
}

// ---------- 분석용: 구글 연락처 전체 읽기 (수정 없음) ----------

const EXPORT_FIELDS = [
  "names", "nicknames", "phoneNumbers", "emailAddresses", "organizations", "memberships", "metadata",
  "biographies", "addresses", "urls", "photos", "userDefined", "birthdays", "events", "externalIds",
  "miscKeywords", "occupations", "imClients", "clientData",
].join(",");

export async function exportGoogleContactsForAnalysis() {
  try {
    const people = await getPeopleClient();
    const groupsRes = await people.contactGroups.list({ pageSize: 1000, groupFields: "name,groupType,memberCount" });
    const groups = (groupsRes.data.contactGroups || []).map(g => ({
      rn: g.resourceName, name: g.formattedName || g.name, type: g.groupType, count: g.memberCount ?? 0,
    }));
    const contacts: any[] = [];
    let pageToken: string | undefined;
    do {
      const res = await people.people.connections.list({
        resourceName: "people/me", pageSize: 1000, pageToken, personFields: EXPORT_FIELDS,
      });
      for (const p of res.data.connections || []) {
        const n = p.names?.[0];
        contacts.push({
          rn: p.resourceName,
          name: n?.displayName || null,
          given: n?.givenName || null,
          family: n?.familyName || null,
          nick: p.nicknames?.map(x => x.value) || [],
          phones: (p.phoneNumbers || []).map(x => ({ v: x.value, t: x.type, c: x.canonicalForm })),
          emails: (p.emailAddresses || []).map(x => ({ v: x.value, t: x.type })),
          orgs: (p.organizations || []).map(x => ({ name: x.name, title: x.title, dept: x.department })),
          groups: (p.memberships || []).map(m => m.contactGroupMembership?.contactGroupResourceName).filter(Boolean),
          sources: (p.metadata?.sources || []).map(s => ({ type: s.type, updated: s.updateTime })),
          bio: (p.biographies?.[0]?.value || "").slice(0, 400) || null,
          addresses: (p.addresses || []).map(a => a.formattedValue || [a.city, a.streetAddress].filter(Boolean).join(" ")).slice(0, 2),
          urls: (p.urls || []).map(u => u.value),
          photo: (p.photos || []).some(ph => !ph.default),
          userDefined: (p.userDefined || []).map(u => ({ k: u.key, v: u.value })),
          birthday: !!p.birthdays?.length,
          events: (p.events || []).map(e => e.type),
          externalIds: (p.externalIds || []).map(e => ({ t: e.type, v: e.value })),
          misc: (p.miscKeywords || []).map(m => ({ t: m.type, v: m.value })),
          ims: (p.imClients || []).map(i => i.protocol),
          erpKey: p.clientData?.find(d => d.key === KEY_FIELD)?.value || null,
        });
      }
      pageToken = res.data.nextPageToken || undefined;
    } while (pageToken);
    return { fetchedAt: new Date().toISOString(), total: contacts.length, groups, contacts };
  } catch (err) {
    throw explainGoogleError(err);
  }
}

// 거래명세표: 프로젝트에서 품목·남은 수량을 끌어와 명세표를 저장하고 PDF·원드라이브·메일로 내보낸다.
// - 저장은 사용자가 작성 화면에서 [저장 확인]을 눌러야만, 메일은 [보내기]를 눌러야만 실행된다.
// - 계산서·수금은 건드리지 않는다. 금액 계산은 화면과 같은 shared/statement.ts를 쓰고 서버가 다시 검증한다.
import type { Express, Request, Response } from "express";
import type { PoolClient } from "pg";
import multer from "multer";
import { z } from "zod";
import { pool } from "./db";
import { readOnly } from "./assistant-reports";
import { companyKey } from "./company-match";
import { projectStages, stageSupply } from "./collection-plan";
import { generateStatementPDF, type StatementPdfData } from "./statement-export";
import {
  computeStatement, remainingOf, statementProblems, STATEMENT_VAT,
  type StatementSource, type StatementStageKey, type StatementState,
} from "@shared/statement";

class UserError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message);
  }
}

const num = (v: unknown) => Number(v ?? 0) || 0;
const won = (n: number) => n.toLocaleString("ko-KR");
const STAGE_KEYS: StatementStageKey[] = ["deposit", "mid", "final"];

// ───────────────────────── 원본(프로젝트) 읽기 ─────────────────────────

export async function loadStatementSource(c: PoolClient, projectIds: string[]): Promise<StatementSource> {
  const ids = Array.from(new Set(projectIds.filter(Boolean))).slice(0, 5);
  if (ids.length === 0) throw new UserError("프로젝트가 필요합니다.");
  const found = (await c.query(`SELECT * FROM projects WHERE id = ANY($1)`, [ids])).rows;
  const rows = ids.map((id) => found.find((p) => p.id === id)).filter(Boolean);
  if (rows.length !== ids.length) throw new UserError("프로젝트를 찾을 수 없습니다.", 404);
  if (rows.some((p) => p.currency === "USD" || p.region === "overseas")) throw new UserError("해외 프로젝트는 거래명세표를 만들지 않습니다.");
  const first = rows[0];
  const sameCustomer = (p: any) =>
    (first.customer_id && p.customer_id === first.customer_id) || companyKey(p.customer_name) === companyKey(first.customer_name);
  if (!rows.every(sameCustomer)) throw new UserError("고객사가 다른 프로젝트는 한 장으로 합칠 수 없습니다.");

  const customer = first.customer_id
    ? (await c.query(`SELECT id, company_name, address, phone, mgmt_email, mgmt_contact_name FROM customers WHERE id = $1`, [first.customer_id])).rows[0]
    : null;
  const contacts: StatementSource["contacts"] = first.customer_id
    ? (await c.query(
        `SELECT contact_name, email FROM companies WHERE customer_id = $1 AND COALESCE(trim(email), '') <> '' ORDER BY contact_name`,
        [first.customer_id],
      )).rows.map((r) => ({ name: r.contact_name || "", email: r.email.trim() }))
    : [];
  if (customer?.mgmt_email?.trim() && !contacts.some((x) => x.email === customer.mgmt_email.trim())) {
    contacts.push({ name: customer.mgmt_contact_name || "경영지원", email: customer.mgmt_email.trim() });
  }

  // 이미 만든 명세표
  const prev = (await c.query(
    `SELECT id, statement_date, supply_amount, projects, lines FROM delivery_statements
     WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(projects) x WHERE x->>'id' = ANY($1))
     ORDER BY statement_date, created_at`,
    [ids],
  )).rows;
  const shareOf = (row: any, id: string) => num((row.projects as any[]).find((x) => x.id === id)?.amount);
  const delivered = new Map<string, number>(
    (await c.query(
      `SELECT source_item_id, SUM(quantity)::int AS q FROM delivery_statement_items
       WHERE project_id = ANY($1) AND source_item_id IS NOT NULL GROUP BY 1`,
      [ids],
    )).rows.map((r) => [r.source_item_id, num(r.q)]),
  );

  // 품목: 프로젝트 품목 → 없으면 연결된 인콰이어리의 마지막 견적
  const items: StatementSource["items"] = [];
  const from = new Set<"project" | "quotation" | "none">();
  for (const p of rows) {
    let list = (await c.query(
      `SELECT id, item_name, spec, quantity, unit_price FROM project_items WHERE project_id = $1 ORDER BY sort_order NULLS LAST, id`,
      [p.id],
    )).rows;
    let kind: "project" | "quotation" | "none" = "project";
    if (list.length === 0 && p.inquiry_id) {
      kind = "quotation";
      list = (await c.query(
        `SELECT id, item_name, spec, quantity, unit_price FROM quotation_items
         WHERE COALESCE(is_adjustment, false) = false
           AND quotation_id = (SELECT id FROM quotations WHERE inquiry_id = $1 AND COALESCE(currency, 'KRW') = 'KRW' ORDER BY created_at DESC LIMIT 1)
         ORDER BY sort_order NULLS LAST, id`,
        [p.inquiry_id],
      )).rows;
    }
    from.add(list.length ? kind : "none");
    for (const i of list) {
      items.push({
        id: i.id,
        projectId: p.id,
        projectNumber: p.project_number || "",
        name: i.item_name,
        spec: i.spec || null,
        quantity: num(i.quantity),
        delivered: delivered.get(i.id) ?? 0,
        unitPrice: num(i.unit_price),
      });
    }
  }

  const others = (await c.query(
    `SELECT id, project_number, description, total_amount, customer_id, customer_name FROM projects
     WHERE NOT (id = ANY($1)) AND COALESCE(currency, 'KRW') = 'KRW' AND COALESCE(region, 'domestic') <> 'overseas'
     ORDER BY year DESC NULLS LAST, registration_date DESC NULLS LAST`,
    [ids],
  )).rows.filter(sameCustomer);

  return {
    projects: rows.map((p) => ({
      id: p.id,
      number: p.project_number || "",
      description: p.description || null,
      folderName: p.folder_name || null,
      hasFolder: !!p.onedrive_folder_id,
      total: num(p.total_amount),
      previous: prev.reduce((t, s) => t + shareOf(s, p.id), 0),
    })),
    customer: {
      id: first.customer_id || null,
      name: customer?.company_name || first.customer_name || "",
      address: customer?.address || null,
      phone: customer?.phone || null,
    },
    contacts,
    // 단계 금액은 프로젝트 한 건일 때만 뜻이 있다
    stages:
      rows.length === 1
        ? projectStages({
            depositRatio: first.deposit_ratio, depositAmount: first.deposit_amount,
            midRatio: first.mid_ratio, midAmount: first.mid_amount,
            finalRatio: first.final_ratio, finalAmount: first.final_amount,
          })
            .map((s, i) => ({ key: STAGE_KEYS[i], name: s.name, ratio: s.ratio || null, supply: stageSupply(num(first.total_amount), s.ratio, s.amount) }))
            .filter((s) => s.supply > 0)
        : [],
    items,
    itemsFrom: from.size > 1 ? "mixed" : (Array.from(from)[0] ?? "none"),
    previous: prev.map((s) => ({
      id: s.id,
      date: s.statement_date,
      amount: ids.reduce((t, id) => t + shareOf(s, id), 0),
      summary: summarize(s.lines),
    })),
    mergeable: others.slice(0, 15).map((p) => ({ id: p.id, number: p.project_number || "", description: p.description || null, total: num(p.total_amount) })),
  };
}

function summarize(lines: any[]): string {
  const real = (lines || []).filter((l) => l.quantity != null);
  if (real.length === 0) return "";
  const head = [real[0].name, real.length === 1 ? real[0].spec : null].filter(Boolean).join(" ");
  return real.length > 1 ? `${head} 외 ${real.length - 1}줄` : head;
}

// ───────────────────────── 입력 검증 ─────────────────────────

const int = z.number().int().min(0).max(2_000_000_000);
const stateSchema = z.object({
  projectIds: z.array(z.string()).min(1).max(5),
  date: z.string(),
  workName: z.string().max(200),
  workNo: z.string().max(100),
  customer: z.object({ name: z.string().max(200), address: z.string().max(300), phone: z.string().max(100) }),
  mode: z.enum(["items", "stage"]),
  stage: z.enum(["deposit", "mid", "final"]).nullable(),
  stageName: z.string().max(200),
  stageSpec: z.string().max(200),
  amount: int,
  amountAuto: z.boolean(),
  rows: z.array(z.object({
    key: z.string().max(100),
    projectId: z.string().nullable(),
    sourceItemId: z.string().nullable(),
    name: z.string().max(300),
    spec: z.string().max(500),
    ordered: int,
    delivered: int,
    qty: int.max(1_000_000),
    unitPrice: int,
    display: z.enum(["show", "hide", "omit"]),
    bundle: z.string().nullable(),
  })).max(300),
  bundles: z.array(z.object({
    key: z.string().max(100), name: z.string().max(300), spec: z.string().max(500), qty: z.number().int().min(1).max(1_000_000), net: z.boolean(),
  })).max(50),
});

function parseState(body: unknown): StatementState {
  const r = stateSchema.safeParse(body);
  if (!r.success) throw new UserError(`입력값이 올바르지 않습니다: ${r.error.issues[0]?.path.join(".")} ${r.error.issues[0]?.message}`);
  return r.data as StatementState;
}

/** 화면이 보낸 납품 수량을 믿지 않고 DB의 남은 수량으로 다시 맞춘다 */
function checkAgainstSource(state: StatementState, src: StatementSource): StatementState {
  if (state.mode === "stage") return { ...state, rows: [], bundles: [] };
  const used = new Set<string>();
  const rows = state.rows.map((r) => {
    if (r.projectId && !state.projectIds.includes(r.projectId)) throw new UserError("다른 프로젝트의 품목이 섞여 있습니다.");
    if (r.sourceItemId === null) return { ...r, ordered: 0, delivered: 0 };
    const item = src.items.find((i) => i.id === r.sourceItemId);
    if (!item) throw new UserError(`'${r.name}' 품목이 프로젝트에서 바뀌었습니다. 화면을 다시 열어 주세요.`, 409);
    if (used.has(item.id)) throw new UserError(`'${r.name}' 품목이 두 번 들어 있습니다.`);
    used.add(item.id);
    const row = { ...r, projectId: item.projectId, ordered: item.quantity, delivered: item.delivered };
    if (row.qty > remainingOf(row)) throw new UserError(`'${r.name}'은(는) ${remainingOf(row)}개만 남았는데 ${row.qty}개를 적었습니다.`, 409);
    return row;
  });
  return { ...state, rows };
}

/** 이번 금액을 프로젝트별 몫으로 나눈다(누계 비교용). 남은 계약금액 비율, 끝수는 마지막 프로젝트 */
export function allocate(src: StatementSource, amount: number): Array<{ id: string; number: string; amount: number }> {
  const left = src.projects.map((p) => Math.max(0, p.total - p.previous));
  const total = left.reduce((a, b) => a + b, 0);
  let rest = amount;
  return src.projects.map((p, i) => {
    const last = i === src.projects.length - 1;
    const share = last ? rest : total > 0 ? Math.round((amount * left[i]) / total) : i === 0 ? amount : 0;
    rest -= share;
    return { id: p.id, number: p.number, amount: share };
  });
}

// ───────────────────────── PDF ─────────────────────────

function dataUrlBuffer(v: unknown): Buffer | null {
  const m = typeof v === "string" ? v.match(/^data:[^;]+;base64,(.+)$/) : null;
  return m ? Buffer.from(m[1], "base64") : null;
}

async function supplierInfo(c: Pick<PoolClient, "query">): Promise<StatementPdfData["supplier"]> {
  const s = (await c.query(
    `SELECT company_name, representative, business_number, address, phone, fax, logo_data, seal_data FROM company_settings LIMIT 1`,
  )).rows[0] ?? {};
  return {
    name: s.company_name || "주식회사 에이아이엠",
    representative: s.representative,
    businessNumber: s.business_number,
    address: s.address,
    phone: s.phone,
    fax: s.fax,
    logo: dataUrlBuffer(s.logo_data),
    seal: dataUrlBuffer(s.seal_data),
  };
}

export async function statePdf(c: Pick<PoolClient, "query">, state: StatementState): Promise<Buffer> {
  return generateStatementPDF({
    date: state.date,
    workName: state.workName,
    workNo: state.workNo,
    customer: state.customer,
    supplier: await supplierInfo(c),
    lines: computeStatement(state).lines,
    supplyAmount: state.amount,
    vatAmount: STATEMENT_VAT(state.amount),
  });
}

async function savedPdf(row: any): Promise<Buffer> {
  return generateStatementPDF({
    date: row.statement_date,
    workName: row.work_name,
    workNo: row.work_no,
    customer: { name: row.customer_name, address: row.customer_address, phone: row.customer_phone },
    supplier: await supplierInfo(pool),
    lines: row.lines,
    supplyAmount: num(row.supply_amount),
    vatAmount: num(row.vat_amount),
  });
}

const safeName = (s: string) => s.replace(/[\/\\:*?"<>|#%]/g, "_").replace(/\s+/g, " ").trim();

// ───────────────────────── 저장 ─────────────────────────

/** 트랜잭션 안에서 부른다. 같은 clientKey로 이미 저장됐으면 그 명세표를 돌려준다(두 번 눌러도 한 건). */
export async function createStatement(
  c: PoolClient,
  input: StatementState,
  opts: { clientKey?: string | null; allowOver?: boolean } = {},
): Promise<{ row: any; existed: boolean }> {
  // 같은 프로젝트를 동시에 저장하면 남은 수량이 어긋나므로 줄을 세운다
  await c.query(`SELECT id FROM projects WHERE id = ANY($1) ORDER BY id FOR UPDATE`, [input.projectIds]);
  if (opts.clientKey) {
    const same = (await c.query(`SELECT * FROM delivery_statements WHERE client_key = $1`, [opts.clientKey])).rows[0];
    if (same) return { row: same, existed: true };
  }
  const src = await loadStatementSource(c, input.projectIds);
  const state = checkAgainstSource(input, src);
  const problems = statementProblems(state);
  if (problems.length) throw new UserError(problems.join(" "));

  const total = src.projects.reduce((t, p) => t + p.total, 0);
  const before = src.projects.reduce((t, p) => t + p.previous, 0);
  // 총액이 비어 있는 옛 프로젝트는 비교할 기준이 없다
  if (total > 0 && before + state.amount > total && !opts.allowOver) {
    throw new UserError(`지금까지 만든 명세표와 합치면 계약금액보다 ${won(before + state.amount - total)}원 많습니다.`, 409, "OVER_TOTAL");
  }
  await statePdf(c, state); // PDF를 만들 수 없는 내용이면 저장하지 않는다

  const { lines } = computeStatement(state);
  const numbers = src.projects.map((p) => p.number).filter(Boolean).join("+");
  const fileName = safeName(`거래명세표_${[numbers, state.customer.name, state.date].filter(Boolean).join("_")}.pdf`);
  const row = (await c.query(
    `INSERT INTO delivery_statements
       (client_key, projects, customer_id, customer_name, customer_address, customer_phone, statement_date,
        work_name, work_no, mode, stage, supply_amount, vat_amount, lines, file_name)
     VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15) RETURNING *`,
    [
      opts.clientKey || null, JSON.stringify(allocate(src, state.amount)), src.customer.id, state.customer.name.trim(),
      state.customer.address.trim() || null, state.customer.phone.trim() || null, state.date,
      state.workName.trim() || null, state.workNo.trim() || null, state.mode, state.mode === "stage" ? state.stage : null,
      state.amount, STATEMENT_VAT(state.amount), JSON.stringify(lines), fileName,
    ],
  )).rows[0];

  let order = 0;
  for (const r of state.rows) {
    if (r.qty <= 0) continue;
    await c.query(
      `INSERT INTO delivery_statement_items (statement_id, project_id, source_item_id, item_name, spec, quantity, unit_price, display, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [row.id, r.projectId ?? (state.projectIds.length === 1 ? state.projectIds[0] : null), r.sourceItemId, r.name.trim(), r.spec.trim() || null,
        r.qty, r.unitPrice, r.display !== "omit" && r.bundle ? "bundle" : r.display, order++],
    );
  }
  return { row, existed: false };
}

/** 프로젝트 폴더의 '거래명세표'에 PDF를 올린다. 실패해도 저장은 유지하고 사유를 남긴다. */
async function uploadToOneDrive(row: any): Promise<any> {
  try {
    const projectId = row.projects?.[0]?.id;
    const p = (await pool.query(`SELECT onedrive_folder_id FROM projects WHERE id = $1`, [projectId])).rows[0];
    if (!p?.onedrive_folder_id) throw new Error("프로젝트에 원드라이브 폴더가 연결되어 있지 않습니다");
    const { ensureChildFolder, uploadNewFile } = await import("./onedrive");
    const folderId = await ensureChildFolder(p.onedrive_folder_id, "거래명세표");
    const file = await uploadNewFile(folderId, row.file_name, await savedPdf(row));
    return (await pool.query(
      `UPDATE delivery_statements SET file_name = $2, onedrive_web_url = $3, onedrive_error = NULL WHERE id = $1 RETURNING *`,
      [row.id, file.name, file.webUrl],
    )).rows[0];
  } catch (e: any) {
    console.log(`거래명세표 OneDrive 저장 실패: ${e.message}`);
    return (await pool.query(`UPDATE delivery_statements SET onedrive_error = $2 WHERE id = $1 RETURNING *`, [row.id, String(e.message).slice(0, 300)])).rows[0];
  }
}

export const toClient = (r: any) => ({
  id: r.id,
  projects: r.projects,
  customerId: r.customer_id,
  customerName: r.customer_name,
  date: r.statement_date,
  mode: r.mode,
  supplyAmount: num(r.supply_amount),
  vatAmount: num(r.vat_amount),
  summary: summarize(r.lines),
  lineCount: (r.lines || []).length,
  fileName: r.file_name,
  onedriveWebUrl: r.onedrive_web_url,
  onedriveError: r.onedrive_error,
  emailedTo: r.emailed_to,
  emailedAt: r.emailed_at,
});

async function getRow(id: string): Promise<any> {
  const row = (await pool.query(`SELECT * FROM delivery_statements WHERE id = $1`, [id])).rows[0];
  if (!row) throw new UserError("명세표를 찾을 수 없습니다.", 404);
  return row;
}

// ───────────────────────── 라우트 ─────────────────────────

const handle = (fn: (req: Request<Record<string, string>>, res: Response) => Promise<unknown>) => async (req: Request<any>, res: Response) => {
  try {
    await fn(req, res);
  } catch (e: any) {
    if (e instanceof UserError) return res.status(e.status).json({ message: e.message, code: e.code });
    console.error("[statements]", e);
    res.status(500).json({ message: e.message });
  }
};

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const splitEmails = (v: unknown) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");

const sealUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });
// PDF에 넣을 수 있는 형식(PNG·JPEG)만 받는다. 확장자가 아니라 파일 내용으로 판단
function sealMime(b: Buffer): string | null {
  if (b.length > 8 && b.subarray(0, 4).toString("hex") === "89504e47") return "image/png";
  if (b.length > 3 && b.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  return null;
}

export function registerStatementRoutes(app: Express) {
  app.get("/api/statements/source", handle(async (req, res) => {
    const ids = String(req.query.projects ?? "").split(",").filter(Boolean);
    res.json(await readOnly((c) => loadStatementSource(c, ids)));
  }));

  app.get("/api/projects/:id/statements", handle(async (req, res) => {
    const r = await pool.query(
      `SELECT * FROM delivery_statements WHERE projects @> $1::jsonb ORDER BY statement_date DESC, created_at DESC`,
      [JSON.stringify([{ id: req.params.id }])],
    );
    res.json(r.rows.map(toClient));
  }));

  // 저장하지 않는 미리보기
  app.post("/api/statements/preview", handle(async (req, res) => {
    const state = parseState(req.body?.state);
    const problems = statementProblems(state);
    if (problems.length) throw new UserError(problems.join(" "));
    res.setHeader("Content-Type", "application/pdf");
    res.send(await statePdf(pool, state));
  }));

  app.post("/api/statements", handle(async (req, res) => {
    const state = parseState(req.body?.state);
    const clientKey = typeof req.body?.clientKey === "string" ? req.body.clientKey.slice(0, 100) : null;
    const c = await pool.connect();
    let saved: { row: any; existed: boolean };
    try {
      await c.query("BEGIN");
      saved = await createStatement(c, state, { clientKey, allowOver: req.body?.allowOver === true });
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    const row = saved.existed ? saved.row : await uploadToOneDrive(saved.row);
    res.status(saved.existed ? 200 : 201).json(toClient(row));
  }));

  app.get("/api/statements/:id/pdf", handle(async (req, res) => {
    const row = await getRow(req.params.id);
    const buf = await savedPdf(row);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${req.query.download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(row.file_name || "거래명세표.pdf")}`);
    res.send(buf);
  }));

  // 원드라이브 저장이 실패했을 때 다시 올리기
  app.post("/api/statements/:id/onedrive", handle(async (req, res) => {
    const row = await getRow(req.params.id);
    if (row.onedrive_web_url) return res.json(toClient(row));
    res.json(toClient(await uploadToOneDrive(row)));
  }));

  // 기록만 지운다. 원드라이브에 올라간 PDF는 그대로 둔다.
  app.delete("/api/statements/:id", handle(async (req, res) => {
    await getRow(req.params.id);
    await pool.query(`DELETE FROM delivery_statements WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  }));

  app.post("/api/statements/:id/send-email", handle(async (req, res) => {
    const to = String(req.body?.to ?? "").trim();
    if (!EMAIL.test(to)) throw new UserError("받는 분 이메일 주소를 확인해 주세요.");
    const cc = splitEmails(req.body?.cc);
    const bad = cc.find((x) => !EMAIL.test(x));
    if (bad) throw new UserError(`참조 주소가 올바르지 않습니다: ${bad}`);
    const row = await getRow(req.params.id);
    const company = (await pool.query(`SELECT company_name, phone, email FROM company_settings LIMIT 1`)).rows[0] ?? {};
    const name = company.company_name || "에이아이엠";
    const body = String(req.body?.body ?? "").trim() || defaultMailBody(row, company);
    const { sendEmailWithAttachment } = await import("./gmail");
    // 참조는 화면에 보인 그대로만 보낸다(자동 참조는 화면에서 미리 채운다)
    const sent = await sendEmailWithAttachment({
      to,
      cc: cc.length ? cc.join(", ") : undefined,
      subject: String(req.body?.subject ?? "").trim() || `[거래명세표] ${row.customer_name} ${row.statement_date} - ${name}`,
      htmlBody: `<div style="font-family: 'Malgun Gothic', sans-serif; padding: 20px;">${escapeHtml(body)}</div>`,
      attachment: { filename: row.file_name || "거래명세표.pdf", content: await savedPdf(row) },
    });
    const updated = await pool
      .query(`UPDATE delivery_statements SET emailed_to = $2, emailed_at = now() WHERE id = $1 RETURNING *`, [row.id, to])
      .then((r) => r.rows[0])
      .catch((e) => {
        // 메일은 이미 나갔다. 기록 실패를 발송 실패로 알리면 두 번 보내게 된다
        console.error("[statements] 발송 기록 실패:", e.message);
        return { ...row, emailed_to: to, emailed_at: new Date().toISOString() };
      });
    res.json({ ...toClient(updated), messageId: sent.messageId });
  }));

  // ── 회사 도장 ──
  app.get("/api/company-settings/seal", handle(async (_req, res) => {
    const v = (await pool.query(`SELECT seal_data FROM company_settings LIMIT 1`)).rows[0]?.seal_data;
    const buf = dataUrlBuffer(v);
    if (!buf) throw new UserError("등록된 도장이 없습니다.", 404);
    res.setHeader("Content-Type", sealMime(buf) || "application/octet-stream");
    res.setHeader("Cache-Control", "private, no-store");
    res.send(buf);
  }));

  app.post("/api/company-settings/seal", sealUpload.single("seal"), handle(async (req, res) => {
    const mime = req.file ? sealMime(req.file.buffer) : null;
    if (!req.file || !mime) throw new UserError("PNG 또는 JPG 이미지를 올려 주세요.");
    const { storage } = await import("./storage");
    await storage.saveCompanySettings({ sealData: `data:${mime};base64,${req.file.buffer.toString("base64")}` });
    res.json({ success: true });
  }));

  app.delete("/api/company-settings/seal", handle(async (_req, res) => {
    await pool.query(`UPDATE company_settings SET seal_data = NULL`);
    res.json({ success: true });
  }));
}

function defaultMailBody(row: any, company: any): string {
  const name = company.company_name || "에이아이엠";
  return [
    "안녕하세요.",
    `${name}입니다.`,
    "",
    "거래명세표를 첨부드리오니 확인 부탁드립니다.",
    `거래일자: ${row.statement_date}`,
    ...(row.work_name ? [`공사명: ${row.work_name}`] : []),
    `합계: ${won(num(row.supply_amount) + num(row.vat_amount))}원 (VAT 포함)`,
    "",
    "감사합니다.",
    name,
    ...(company.phone ? [`Tel: ${company.phone}`] : []),
  ].join("\n");
}

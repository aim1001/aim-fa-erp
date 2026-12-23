// AI 비서 견적 초안 저장. 사용자가 카드에서 [저장 확인]을 눌러야만 불린다.
// 견적과 품목을 한 트랜잭션으로 넣고, 번호·할인 스냅샷은 서버가 다시 계산한다. 결과는 견적 화면에서 만든 작성중 견적과 같다.
// 메일은 기존 POST /api/quotations/:id/send-email을 그대로 쓴다.
import type { Express, Request, Response } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { pool } from "./db";
import { quoteDiscountSnapshot, serializeNego } from "@shared/quotation-totals";
import { addDays, draftProblems, draftTotals, lineAmount, nextQuoteNumber, TRUNC_UNITS, type QuoteDraftState } from "@shared/quotation-draft";

class UserError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const MAX = 2_000_000_000; // integer 컬럼 한도
const text = (n: number) => z.string().max(n);
const stateSchema = z.object({
  inquiryId: text(100).min(1),
  quoteName: text(200),
  quoteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "견적일자를 확인하세요"),
  deliveryDays: z.number().int().min(1).max(999).nullable(),
  notes: text(5000),
  nego: z.object({
    categoryDiscounts: z.record(text(100), z.number().min(0).max(100)),
    totalNegoType: z.enum(["pct", "amt"]),
    totalNegoValue: z.number().min(0).max(MAX),
    truncUnit: z.number().refine((v) => TRUNC_UNITS.includes(v), "절사 단위를 확인하세요"),
  }),
  items: z.array(z.object({
    itemCode: text(100).nullable(),
    itemName: text(300),
    spec: text(1000).nullable(),
    quantity: z.number().int().min(1).max(100000),
    unitPrice: z.number().int().min(-MAX).max(MAX),
    costPrice: z.number().int().min(0).max(MAX),
    category1: text(100).nullable(),
    category2: text(100).nullable(),
    isAdjustment: z.boolean(),
  })).min(1).max(100),
});

export function parseDraftState(raw: unknown): QuoteDraftState {
  const r = stateSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new UserError(`입력값이 올바르지 않습니다: ${i.path.join(".")} ${i.message}`);
  }
  const problems = draftProblems(r.data);
  if (problems.length) throw new UserError(problems.join(" "));
  if (r.data.items.some((i) => Math.abs(lineAmount(i)) > MAX) || Math.abs(draftTotals(r.data).supplyAmount) > MAX) throw new UserError("금액이 너무 큽니다.");
  return r.data;
}

/** 저장. draftId를 견적 id로 써서 같은 카드를 두 번 눌러도 한 건만 생긴다. 트랜잭션은 부르는 쪽이 연다. */
export async function createQuotationFromDraft(c: Pick<PoolClient, "query">, draftId: string, s: QuoteDraftState) {
  const inq = (await c.query(
    `SELECT id, year, inquiry_number, customer_name, region FROM inquiries WHERE id = $1 FOR UPDATE`,
    [s.inquiryId],
  )).rows[0];
  if (!inq) throw new UserError("인콰이어리를 찾을 수 없습니다. 삭제되었을 수 있습니다.", 404);
  if (inq.region === "overseas") throw new UserError("해외(USD) 견적은 견적 화면에서 만들어 주세요.");

  const again = (await c.query(`SELECT id, quote_number, inquiry_id FROM quotations WHERE id = $1`, [draftId])).rows[0];
  if (again) {
    if (again.inquiry_id !== inq.id) throw new UserError("이미 다른 인콰이어리에 저장된 초안입니다.", 409);
    return { id: again.id as string, quoteNumber: again.quote_number as string, existed: true };
  }

  const existing = (await c.query(`SELECT quote_number FROM quotations WHERE inquiry_id = $1`, [inq.id])).rows.map((r) => String(r.quote_number));
  const quoteNumber = nextQuoteNumber({ year: inq.year, inquiryNumber: inq.inquiry_number }, existing);
  const rows = s.items.map((i) => ({ ...i, amount: lineAmount(i) }));
  const snap = quoteDiscountSnapshot({ status: "draft", currency: "KRW" }, rows, s.nego);

  await c.query(
    `INSERT INTO quotations (id, inquiry_id, quote_number, quote_name, quote_date, valid_until, notes, status,
       adjustment_amount, discount_type, discount_value, discount_trunc_unit, category_discounts, delivery_days, currency, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9, $10, $11, $12, $13, 'KRW', $14)`,
    [
      draftId, inq.id, quoteNumber, s.quoteName.trim() || null, s.quoteDate, addDays(s.quoteDate, 30), s.notes.trim() || null,
      snap.adjustmentAmount, snap.discountType, snap.discountValue, s.nego.truncUnit > 0 ? String(s.nego.truncUnit) : "none",
      serializeNego(s.nego), s.deliveryDays, new Date().toISOString(),
    ],
  );
  for (let n = 0; n < rows.length; n++) {
    const i = rows[n];
    await c.query(
      `INSERT INTO quotation_items (quotation_id, item_code, item_name, spec, quantity, cost_price, unit_price, amount, category1, category2, sort_order, is_adjustment)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [draftId, i.itemCode, i.itemName.trim(), i.spec?.trim() || null, i.quantity, i.costPrice, i.unitPrice, i.amount, i.category1, i.category2, n, i.isAdjustment],
    );
  }
  return { id: draftId, quoteNumber, existed: false };
}

export function registerQuotationDraftRoutes(app: Express) {
  app.post("/api/quotations/from-draft", async (req: Request, res: Response) => {
    try {
      const draftId = String(req.body?.draftId ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(draftId)) throw new UserError("초안 번호가 올바르지 않습니다.");
      const state = parseDraftState(req.body?.state);
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const saved = await createQuotationFromDraft(c, draftId, state);
        await c.query("COMMIT");
        res.status(saved.existed ? 200 : 201).json(saved);
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    } catch (e: any) {
      if (!(e instanceof UserError)) console.error("견적 초안 저장 오류:", e);
      res.status(e instanceof UserError ? e.status : 500).json({ message: e.message || "저장 실패" });
    }
  });
}

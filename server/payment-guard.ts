// 이중 수금 차단.
//
// 규칙: 매출계산서 한 장에 달린 '완료' 수금이 이미 계산서 합계를 채웠으면,
//       그 계산서에 완료 수금을 한 줄 더 얹을 수 없다.
//
// 왜 DB 트리거인가: 수금을 완료로 바꾸는 경로가 화면·일괄 처리·은행 연결·AI 비서·직접 SQL 등
// 여러 곳이라, 경로마다 검사를 넣으면 빠지는 곳이 생긴다(2026-12 실제 발생: 계산서 5장, 5,098만 원 이중 계상).
// 트리거는 어느 경로로 들어와도 같은 규칙을 적용한다.
//
// 막지 않는 것:
// - 분할 수금(합계를 채우기 전의 추가 입금), 마지막 입금이 합계를 조금 넘는 경우
// - 이미 완료인 기록의 금액·날짜 수정
// - 합계가 0 이하인 계산서(취소·수정 계산서), 계산서에 연결되지 않은 수금, 지출
//
// 서버 시작 시 runAutoMigrations(server/index.ts)가 아래 SQL을 실행한다(멱등).

export const DOUBLE_COLLECTION_CODE = "AF001";

export const PAYMENT_GUARD_DDL: string[] = [
  `CREATE OR REPLACE FUNCTION aim_block_double_collection() RETURNS trigger AS $fn$
DECLARE
  inv_total numeric;
  others numeric;
BEGIN
  IF NEW.type IS DISTINCT FROM 'income' OR NEW.status IS DISTINCT FROM 'completed' OR NEW.sales_invoice_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.type = 'income' AND OLD.status = 'completed' AND OLD.sales_invoice_id IS NOT DISTINCT FROM NEW.sales_invoice_id THEN
      RETURN NEW;
    END IF;
  END IF;
  -- 같은 계산서에 대한 동시 처리를 한 줄로 세운다
  SELECT total_amount INTO inv_total FROM sales_invoices WHERE id = NEW.sales_invoice_id FOR NO KEY UPDATE;
  IF inv_total IS NULL OR inv_total <= 0 THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(SUM(COALESCE(actual_amount, amount)), 0) INTO others
    FROM payments
   WHERE sales_invoice_id = NEW.sales_invoice_id AND type = 'income' AND status = 'completed' AND id <> NEW.id;
  IF others >= inv_total THEN
    RAISE EXCEPTION '이 계산서는 이미 전액 수금 완료로 기록되어 있습니다 (계산서 %원, 완료된 수금 %원). 같은 입금을 한 번 더 기록하는 것이라면 이 수금 기록은 지우세요.',
      to_char(inv_total, 'FM999,999,999,999'), to_char(others, 'FM999,999,999,999')
      USING ERRCODE = '${DOUBLE_COLLECTION_CODE}';
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql`,
  `CREATE OR REPLACE TRIGGER payments_block_double_collection
   BEFORE INSERT OR UPDATE OF status, sales_invoice_id, type ON payments
   FOR EACH ROW EXECUTE FUNCTION aim_block_double_collection()`,
];

/** DB가 이중 수금으로 막은 오류인지 */
export function isDoubleCollection(err: any): boolean {
  return err?.code === DOUBLE_COLLECTION_CODE || err?.cause?.code === DOUBLE_COLLECTION_CODE;
}

/** 화면에 그대로 보여줄 안내 문구 */
export function doubleCollectionMessage(err: any): string {
  const raw = err?.code === DOUBLE_COLLECTION_CODE ? err?.message : err?.cause?.message;
  return raw || "이 계산서는 이미 전액 수금 완료로 기록되어 있습니다.";
}

type Queryable = { query: (sql: string, args?: any[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/**
 * 계산서들에 달린 미완료 수금을 한 줄씩 차례로 완료 처리한다(일괄 처리용).
 * 한 문장으로 한꺼번에 바꾸면 중복 기록 하나 때문에 전체가 실패하므로 나눠서 처리하고,
 * 이미 전액 수금된 계산서의 남은 줄은 건너뛴다. 프로젝트 수금을 먼저 완료시켜 그쪽이 남게 한다.
 */
export async function completeIncomeForInvoices(
  db: Queryable,
  invoiceIds: string[],
  opts: { fillActual: boolean },
): Promise<{ updated: number; skipped: number }> {
  if (!invoiceIds.length) return { updated: 0, skipped: 0 };
  const { rows } = await db.query(
    `SELECT id FROM payments
      WHERE type = 'income' AND status <> 'completed' AND sales_invoice_id = ANY($1::varchar[])
      ORDER BY sales_invoice_id, (project_id IS NULL), split_index NULLS LAST, id`,
    [invoiceIds],
  );
  const sql = opts.fillActual
    ? `UPDATE payments SET status = 'completed',
         actual_date = COALESCE(actual_date, planned_date),
         actual_amount = COALESCE(actual_amount, amount)
       WHERE id = $1 AND status <> 'completed'`
    : `UPDATE payments SET status = 'completed' WHERE id = $1 AND status <> 'completed'`;
  let updated = 0;
  let skipped = 0;
  for (const r of rows) {
    try {
      const res = await db.query(sql, [r.id]);
      updated += res.rowCount ?? 0;
    } catch (e: any) {
      if (!isDoubleCollection(e)) throw e;
      skipped++;
    }
  }
  return { updated, skipped };
}

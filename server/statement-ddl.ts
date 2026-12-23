// 거래명세표 테이블. 멱등 SQL이라 몇 번 실행해도 같다(db:push 금지 — CLAUDE.md 참고).
// 서버 시작 시 runAutoMigrations()가 실행한다.
export const STATEMENT_DDL = [
  `ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS seal_data text`,
  `CREATE TABLE IF NOT EXISTS delivery_statements (
    id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
    client_key text UNIQUE,
    projects jsonb NOT NULL DEFAULT '[]'::jsonb,
    customer_id varchar,
    customer_name text NOT NULL,
    customer_address text,
    customer_phone text,
    statement_date text NOT NULL,
    work_name text,
    work_no text,
    mode text NOT NULL DEFAULT 'items',
    stage text,
    supply_amount integer NOT NULL,
    vat_amount integer NOT NULL,
    lines jsonb NOT NULL,
    file_name text,
    onedrive_web_url text,
    onedrive_error text,
    emailed_to text,
    emailed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS delivery_statement_items (
    id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
    statement_id varchar NOT NULL REFERENCES delivery_statements(id) ON DELETE CASCADE,
    project_id varchar,
    source_item_id varchar,
    item_name text NOT NULL,
    spec text,
    quantity integer NOT NULL,
    unit_price integer NOT NULL DEFAULT 0,
    display text NOT NULL DEFAULT 'show',
    sort_order integer DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS delivery_statements_projects_idx ON delivery_statements USING gin (projects jsonb_path_ops)`,
  `CREATE INDEX IF NOT EXISTS delivery_statement_items_statement_idx ON delivery_statement_items (statement_id)`,
  `CREATE INDEX IF NOT EXISTS delivery_statement_items_source_idx ON delivery_statement_items (source_item_id)`,
];

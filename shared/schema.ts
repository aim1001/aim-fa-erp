import { sql } from "drizzle-orm";
import { pgTable, text, varchar, integer, numeric, date, timestamp, boolean, uniqueIndex, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const customers = pgTable("customers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyName: text("company_name").notNull(),
  businessNumber: text("business_number"),
  representative: text("representative"),
  address: text("address"),
  businessType: text("business_type"),
  businessCategory: text("business_category"),
  phone: text("phone"),
  fax: text("fax"),
  memo: text("memo"),
  isFavorite: boolean("is_favorite").default(false),
  mgmtDepartment: text("mgmt_department"),
  mgmtContactName: text("mgmt_contact_name"),
  mgmtPhone: text("mgmt_phone"),
  mgmtMobile: text("mgmt_mobile"),
  mgmtFax: text("mgmt_fax"),
  mgmtEmail: text("mgmt_email"),
  notes: text("notes"),
  primaryContact: text("primary_contact"),
  registrationDate: text("registration_date"),
  region: text("region").default("domestic"), // domestic | overseas
  country: text("country"),
});

export const companies = pgTable("companies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  customerId: varchar("customer_id"),
  companyName: text("company_name").notNull(),
  address: text("address"),
  contactName: text("contact_name"),
  email: text("email"),
  phone: text("phone"),
  fax: text("fax"),
  memo: text("memo"),
  position: text("position"),
  department: text("department"),
  isTemporary: boolean("is_temporary").default(true),
});

export const inquiries = pgTable("inquiries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  inquiryNumber: text("inquiry_number").notNull(),
  customerName: text("customer_name").notNull(),
  productInfo: text("product_info"),
  year: integer("year").notNull(),
  probability: integer("probability").default(0),
  expectedDate: text("expected_date"),
  paymentTerms: text("payment_terms"),
  memo: text("memo"),
  status: text("status").default("none"),
  onedriveFolderId: text("onedrive_folder_id"),
  onedriveFolderName: text("onedrive_folder_name"),
  source: text("source").default("onedrive"),
  productWidth: text("product_width"),
  productDepth: text("product_depth"),
  productHeight: text("product_height"),
  weight: text("weight"),
  material: text("material"),
  productType: text("product_type"),
  industry: text("industry"),
  supplySpeed: text("supply_speed"),
  contractRatio: integer("contract_ratio"),
  contractTimingType: text("contract_timing_type"),
  contractTimingDays: integer("contract_timing_days"),
  midRatio: integer("mid_ratio"),
  midAfterDelivery: text("mid_after_delivery"),
  midTimingType: text("mid_timing_type"),
  midTimingDays: integer("mid_timing_days"),
  finalRatio: integer("final_ratio"),
  finalAfterDelivery: text("final_after_delivery"),
  finalTimingType: text("final_timing_type"),
  finalTimingDays: integer("final_timing_days"),
  deliveryDate: text("delivery_date"),
  customerId: varchar("customer_id"),
  companyId: varchar("company_id"),
  snapshotCompanyName: text("snapshot_company_name"),
  snapshotAddress: text("snapshot_address"),
  snapshotContactName: text("snapshot_contact_name"),
  snapshotEmail: text("snapshot_email"),
  snapshotPhone: text("snapshot_phone"),
  contractClauses: text("contract_clauses"),
  warrantyTerms: text("warranty_terms"),
  staffId: varchar("staff_id"),
  isFavorite: boolean("is_favorite").default(false),
  isWebInquiry: boolean("is_web_inquiry").default(false),
  lastQuoteSales: integer("last_quote_sales"),
  lastQuoteCost: integer("last_quote_cost"),
  lastQuoteMargin: integer("last_quote_margin"),
  region: text("region").default("domestic"), // domestic | overseas
  createdAt: timestamp("created_at").defaultNow(),
});

export const inquiryFiles = pgTable("inquiry_files", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  inquiryId: varchar("inquiry_id").notNull(),
  fileName: text("file_name").notNull(),
  fileType: text("file_type"),
  onedriveItemId: text("onedrive_item_id"),
  webUrl: text("web_url"),
  size: integer("size"),
});

export const productImages = pgTable("product_images", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  inquiryId: varchar("inquiry_id").notNull(),
  imageData: text("image_data").notNull(),
  sortOrder: integer("sort_order").default(0),
});

export const vendors = pgTable("vendors", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyName: text("company_name").notNull(),
  businessNumber: text("business_number"),
  representative: text("representative"),
  address: text("address"),
  phone: text("phone"),
  fax: text("fax"),
  memo: text("memo"),
  contactName: text("contact_name"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  bankName: text("bank_name"),
  bankAccount: text("bank_account"),
  isFavorite: boolean("is_favorite").default(false),
  defaultPaymentTerms: text("default_payment_terms"),
  businessType: text("business_type"), // '개인' | '법인'
});

export const vendorContacts = pgTable("vendor_contacts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  vendorId: varchar("vendor_id").notNull(),
  name: text("name").notNull(),
  email: text("email"),
  phone: text("phone"),
});

export const insertVendorContactSchema = createInsertSchema(vendorContacts).omit({ id: true });
export type InsertVendorContact = z.infer<typeof insertVendorContactSchema>;
export type VendorContact = typeof vendorContacts.$inferSelect;

export const salesInvoices = pgTable("sales_invoices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  customerId: varchar("customer_id"),
  projectId: varchar("project_id"),
  invoiceNumber: text("invoice_number"),
  issueDate: text("issue_date"),
  writeDate: text("write_date"),
  businessNumber: text("business_number"),
  companyName: text("company_name"),
  representative: text("representative"),
  address: text("address"),
  email1: text("email1"),
  email2: text("email2"),
  year: integer("year"),
  item: text("item"),
  quantity: integer("quantity"),
  unitPrice: integer("unit_price"),
  supplyAmount: integer("supply_amount"),
  taxAmount: integer("tax_amount"),
  totalAmount: integer("total_amount"),
  memo: text("memo"),
  status: text("status").default("pending"),
  invoiceStage: text("invoice_stage"),
  plannedIssueDate: text("planned_issue_date"),
});

export const purchaseInvoices = pgTable("purchase_invoices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  vendorId: varchar("vendor_id"),
  projectId: varchar("project_id"),
  invoiceNumber: text("invoice_number"),
  issueDate: text("issue_date"),
  writeDate: text("write_date"),
  businessNumber: text("business_number"),
  companyName: text("company_name"),
  representative: text("representative"),
  address: text("address"),
  email1: text("email1"),
  year: integer("year"),
  item: text("item"),
  quantity: integer("quantity"),
  unitPrice: integer("unit_price"),
  supplyAmount: integer("supply_amount"),
  taxAmount: integer("tax_amount"),
  totalAmount: integer("total_amount"),
  memo: text("memo"),
  status: text("status").default("pending"),
});

export const payments = pgTable("payments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  type: text("type").notNull(),
  salesInvoiceId: varchar("sales_invoice_id"),
  purchaseInvoiceId: varchar("purchase_invoice_id"),
  projectId: varchar("project_id"),
  companyName: text("company_name"),
  description: text("description"),
  amount: integer("amount"),
  paymentMethod: text("payment_method"),
  plannedDate: text("planned_date"),
  actualDate: text("actual_date"),
  actualAmount: integer("actual_amount"),
  status: text("status").default("planned"),
  splitIndex: integer("split_index").default(1),
  splitTotal: integer("split_total").default(1),
  category: text("category"),
  recurringExpenseId: varchar("recurring_expense_id"),
  // 수출 수금: amountFx(USD) 예정, actualAmount는 실제 원화 입금액 (환차손익은 shared/export-revenue.ts)
  currency: text("currency").default("KRW"),
  amountFx: numeric("amount_fx", { precision: 14, scale: 2 }),
});

export const insertCustomerSchema = createInsertSchema(customers).omit({
  id: true,
});

export const insertCompanySchema = createInsertSchema(companies).omit({
  id: true,
});

export const insertInquirySchema = createInsertSchema(inquiries).omit({
  id: true,
});

export const insertInquiryFileSchema = createInsertSchema(inquiryFiles).omit({
  id: true,
});

export const insertProductImageSchema = createInsertSchema(productImages).omit({
  id: true,
});

export const insertVendorSchema = createInsertSchema(vendors).omit({
  id: true,
});

export const insertSalesInvoiceSchema = createInsertSchema(salesInvoices).omit({
  id: true,
});

export const insertPurchaseInvoiceSchema = createInsertSchema(purchaseInvoices).omit({
  id: true,
});

export type InsertCustomer = z.infer<typeof insertCustomerSchema>;
export type Customer = typeof customers.$inferSelect;
export type InsertCompany = z.infer<typeof insertCompanySchema>;
export type Company = typeof companies.$inferSelect;
export type InsertInquiry = z.infer<typeof insertInquirySchema>;
export type Inquiry = typeof inquiries.$inferSelect;
export type InsertInquiryFile = z.infer<typeof insertInquiryFileSchema>;
export type InquiryFile = typeof inquiryFiles.$inferSelect;
export type InsertProductImage = z.infer<typeof insertProductImageSchema>;
export type ProductImage = typeof productImages.$inferSelect;
export type InsertVendor = z.infer<typeof insertVendorSchema>;
export type Vendor = typeof vendors.$inferSelect;
export type InsertSalesInvoice = z.infer<typeof insertSalesInvoiceSchema>;
export type SalesInvoice = typeof salesInvoices.$inferSelect;
export type InsertPurchaseInvoice = z.infer<typeof insertPurchaseInvoiceSchema>;
export type PurchaseInvoice = typeof purchaseInvoices.$inferSelect;

export const insertPaymentSchema = createInsertSchema(payments).omit({
  id: true,
});
export type InsertPayment = z.infer<typeof insertPaymentSchema>;
export type Payment = typeof payments.$inferSelect;

export const projects = pgTable("projects", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectNumber: text("project_number"),
  customerName: text("customer_name"),
  customerId: varchar("customer_id"),
  description: text("description"),
  year: integer("year"),
  folderName: text("folder_name"),
  onedriveFolderId: text("onedrive_folder_id"),
  onedriveWebUrl: text("onedrive_web_url"),
  status: text("status").default("active"),
  memo: text("memo"),
  totalAmount: integer("total_amount"),
  depositRatio: integer("deposit_ratio"),
  depositAmount: integer("deposit_amount"),
  depositTimingType: text("deposit_timing_type"),
  depositTimingDays: integer("deposit_timing_days"),
  midRatio: integer("mid_ratio"),
  midAmount: integer("mid_amount"),
  midTimingType: text("mid_timing_type"),
  midTimingDays: integer("mid_timing_days"),
  midAfterDelivery: text("mid_after_delivery"),
  finalRatio: integer("final_ratio"),
  finalAmount: integer("final_amount"),
  finalTimingType: text("final_timing_type"),
  finalTimingDays: integer("final_timing_days"),
  finalAfterDelivery: text("final_after_delivery"),
  invoicePlan: text("invoice_plan").default("split"),
  deliveryDate: text("delivery_date"),
  registrationDate: text("registration_date"),
  completionDate: text("completion_date"),
  inquiryId: varchar("inquiry_id"),
  warrantyTerms: text("warranty_terms"),
  contractClauses: text("contract_clauses"),
  // 해외 프로젝트: 계약은 USD. totalAmount(원화)는 견적 기준환율 환산 추정액.
  // 세금계산서 없이 선적(수출 매출) 1건으로 매출 확정 — 원화 매출·환차손익은 shared/export-revenue.ts에서 계산
  region: text("region").default("domestic"),
  currency: text("currency").default("KRW"),
  contractAmountFx: numeric("contract_amount_fx", { precision: 14, scale: 2 }),
  quoteRate: numeric("quote_rate", { precision: 10, scale: 2 }),
  shipDate: text("ship_date"), // 선적일 = 공급시기
  shipRate: numeric("ship_rate", { precision: 10, scale: 2 }), // 선적일 기준환율
  exportDeclNo: text("export_decl_no"), // 수출신고번호
  commercialInvoiceNo: text("commercial_invoice_no"),
});

export const insertProjectSchema = createInsertSchema(projects).omit({
  id: true,
});
export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Project = typeof projects.$inferSelect;

export const projectItems = pgTable("project_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectId: varchar("project_id").notNull(),
  itemCode: text("item_code"),
  itemName: text("item_name").notNull(),
  spec: text("spec"),
  quantity: integer("quantity").notNull().default(1),
  costPrice: integer("cost_price").default(0),
  unitPrice: integer("unit_price").notNull().default(0),
  amount: integer("amount").notNull().default(0),
  category1: text("category1"),
  category2: text("category2"),
  sortOrder: integer("sort_order").default(0),
});

export const insertProjectItemSchema = createInsertSchema(projectItems).omit({ id: true });
export type InsertProjectItem = z.infer<typeof insertProjectItemSchema>;
export type ProjectItem = typeof projectItems.$inferSelect;

export const itemMaster = pgTable("item_master", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  category1: text("category1").notNull(),
  category2: text("category2"),
  itemCode: text("item_code").notNull().unique(),
  itemName: text("item_name").notNull(),
  spec: text("spec"),
  cost: integer("cost"),
  salesPrice: integer("sales_price"),
  active: boolean("active").default(true),
  itemType: text("item_type"),
  thumbUrl: text("thumb_url"),
  mainImageUrl: text("main_image_url"),
  isFavorite: boolean("is_favorite").default(false),
});

export const itemInventory = pgTable("item_inventory", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  itemCode: text("item_code").notNull(),
  stockType: text("stock_type").notNull(),
  qty: integer("qty").default(0),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const itemDocument = pgTable("item_document", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  itemCode: text("item_code").notNull(),
  docType: text("doc_type").notNull(),
  url: text("url"),
  name: text("name"),
});

export const insertItemMasterSchema = createInsertSchema(itemMaster).omit({ id: true });
export const insertItemInventorySchema = createInsertSchema(itemInventory).omit({ id: true });
export const insertItemDocumentSchema = createInsertSchema(itemDocument).omit({ id: true });
export type InsertItemMaster = z.infer<typeof insertItemMasterSchema>;
export type ItemMaster = typeof itemMaster.$inferSelect;
export type InsertItemInventory = z.infer<typeof insertItemInventorySchema>;
export type ItemInventory = typeof itemInventory.$inferSelect;
export type InsertItemDocument = z.infer<typeof insertItemDocumentSchema>;
export type ItemDocument = typeof itemDocument.$inferSelect;

export const purchaseItems = pgTable("purchase_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  category1: text("category1").notNull(),
  category2: text("category2"),
  itemName: text("item_name").notNull(),
  brand: text("brand"),
  originCountry: text("origin_country"),
  itemCode: text("item_code").notNull().unique(),
  spec: text("spec"),
  defaultVendor: text("default_vendor"),
  vendorId: varchar("vendor_id"),
  cost: integer("cost"),
  currency: text("currency").default("won"),
  leadTimeDays: integer("lead_time_days"),
  isStockItem: boolean("is_stock_item").default(false),
  itemType: text("item_type"),
  unit: text("unit").default("ea"),
  active: boolean("active").default(true),
  safetyStock: integer("safety_stock"),
  moq: integer("moq"),
  remark: text("remark"),
  isFavorite: boolean("is_favorite").default(false),
});

export const insertPurchaseItemSchema = createInsertSchema(purchaseItems).omit({ id: true });
export type InsertPurchaseItem = z.infer<typeof insertPurchaseItemSchema>;
export type PurchaseItem = typeof purchaseItems.$inferSelect;

export const itemComponents = pgTable("item_components", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  itemMasterId: varchar("item_master_id").notNull(),
  purchaseItemId: varchar("purchase_item_id"),
  itemName: text("item_name").notNull(),
  spec: text("spec"),
  quantity: integer("quantity").notNull().default(1),
  unitCost: integer("unit_cost"),
  isAdjustment: boolean("is_adjustment").default(false),
  sortOrder: integer("sort_order").default(0),
  remark: text("remark"),
});

export const insertItemComponentSchema = createInsertSchema(itemComponents).omit({ id: true });
export type InsertItemComponent = z.infer<typeof insertItemComponentSchema>;
export type ItemComponent = typeof itemComponents.$inferSelect;

export const purchaseOrders = pgTable("purchase_orders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  orderNumber: text("order_number"),
  vendor: text("vendor"),
  vendorId: varchar("vendor_id"),
  description: text("description"),
  supplyAmount: integer("supply_amount"),
  taxAmount: integer("tax_amount"),
  totalAmount: integer("total_amount"),
  orderDate: text("order_date"),
  leadDays: integer("lead_days"),
  expectedDeliveryDate: text("expected_delivery_date"),
  actualDeliveryDate: text("actual_delivery_date"),
  status: text("status").default("일반"),
  receivingCompleted: boolean("receiving_completed").default(false),
  purchaseInvoiceId: varchar("purchase_invoice_id"),
  paymentId: varchar("payment_id"),
  year: integer("year"),
  folderName: text("folder_name"),
  onedriveFolderId: text("onedrive_folder_id"),
  onedriveWebUrl: text("onedrive_web_url"),
  memo: text("memo"),
  staffId: varchar("staff_id"),
  contactPerson: text("contact_person"),
  vendorContactId: varchar("vendor_contact_id"),
  paymentTerms: text("payment_terms"),
  deliveryLocation: text("delivery_location"),
  warrantyTerms: text("warranty_terms"),
  calendarEventId: text("calendar_event_id"),
});

export const insertPurchaseOrderSchema = createInsertSchema(purchaseOrders).omit({ id: true });
export type InsertPurchaseOrder = z.infer<typeof insertPurchaseOrderSchema>;
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;

export const purchaseOrderItems = pgTable("purchase_order_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  purchaseOrderId: varchar("purchase_order_id").notNull(),
  itemCode: text("item_code"),
  itemName: text("item_name").notNull(),
  spec: text("spec"),
  brand: text("brand"),
  quantity: integer("quantity").notNull().default(1),
  unitPrice: integer("unit_price").notNull().default(0),
  amount: integer("amount").notNull().default(0),
  category1: text("category1"),
  sortOrder: integer("sort_order").default(0),
  isAdjustment: boolean("is_adjustment").default(false),
});

export const insertPurchaseOrderItemSchema = createInsertSchema(purchaseOrderItems).omit({ id: true });
export type InsertPurchaseOrderItem = z.infer<typeof insertPurchaseOrderItemSchema>;
export type PurchaseOrderItem = typeof purchaseOrderItems.$inferSelect;

// 발주서 ↔ 매입계산서 N:M 연결 테이블
export const purchaseOrderInvoiceLinks = pgTable("purchase_order_invoice_links", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  purchaseOrderId: varchar("purchase_order_id").notNull(),
  purchaseInvoiceId: varchar("purchase_invoice_id").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
});
export type PurchaseOrderInvoiceLink = typeof purchaseOrderInvoiceLinks.$inferSelect;

export const onedriveTokens = pgTable("onedrive_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  accountName: text("account_name"),
  accountEmail: text("account_email"),
});

export type OnedriveToken = typeof onedriveTokens.$inferSelect;

export const inquiryMemos = pgTable("inquiry_memos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  inquiryId: varchar("inquiry_id").notNull(),
  content: text("content").notNull(),
  createdAt: text("created_at").notNull(),
});

export const insertInquiryMemoSchema = createInsertSchema(inquiryMemos).omit({ id: true });
export type InsertInquiryMemo = z.infer<typeof insertInquiryMemoSchema>;
export type InquiryMemo = typeof inquiryMemos.$inferSelect;

export const inquiryTasks = pgTable("inquiry_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  inquiryId: varchar("inquiry_id").notNull(),
  content: text("content").notNull(),
  completed: boolean("completed").default(false).notNull(),
  dueDate: text("due_date"),
  dueTime: text("due_time"),
  calendarEventId: text("calendar_event_id"),
  taskType: text("task_type").default("todo"),
  staffId: varchar("staff_id"),
  createdAt: text("created_at").notNull(),
});

export const insertInquiryTaskSchema = createInsertSchema(inquiryTasks).omit({ id: true });
export type InsertInquiryTask = z.infer<typeof insertInquiryTaskSchema>;
export type InquiryTask = typeof inquiryTasks.$inferSelect;

export const projectTasks = pgTable("project_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectId: varchar("project_id").notNull(),
  content: text("content").notNull(),
  completed: boolean("completed").default(false).notNull(),
  dueDate: text("due_date"),
  dueTime: text("due_time"),
  calendarEventId: text("calendar_event_id"),
  taskType: text("task_type").default("todo"),
  staffId: varchar("staff_id"),
  createdAt: text("created_at").notNull(),
});

export const insertProjectTaskSchema = createInsertSchema(projectTasks).omit({ id: true });
export type InsertProjectTask = z.infer<typeof insertProjectTaskSchema>;
export type ProjectTask = typeof projectTasks.$inferSelect;

export const purchaseOrderTasks = pgTable("purchase_order_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  purchaseOrderId: varchar("purchase_order_id"),
  content: text("content").notNull(),
  completed: boolean("completed").default(false).notNull(),
  dueDate: text("due_date"),
  dueTime: text("due_time"),
  calendarEventId: text("calendar_event_id"),
  taskType: text("task_type").default("schedule"),
  staffId: varchar("staff_id"),
  createdAt: text("created_at").notNull(),
});

export const insertPurchaseOrderTaskSchema = createInsertSchema(purchaseOrderTasks).omit({ id: true });
export type InsertPurchaseOrderTask = z.infer<typeof insertPurchaseOrderTaskSchema>;
export type PurchaseOrderTask = typeof purchaseOrderTasks.$inferSelect;

export const financeTasks = pgTable("finance_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  category: text("category"),
  content: text("content").notNull(),
  completed: boolean("completed").default(false).notNull(),
  dueDate: text("due_date"),
  dueTime: text("due_time"),
  calendarEventId: text("calendar_event_id"),
  taskType: text("task_type").default("schedule"),
  staffId: varchar("staff_id"),
  createdAt: text("created_at").notNull(),
});

export const insertFinanceTaskSchema = createInsertSchema(financeTasks).omit({ id: true });
export type InsertFinanceTask = z.infer<typeof insertFinanceTaskSchema>;
export type FinanceTask = typeof financeTasks.$inferSelect;

export const quotations = pgTable("quotations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  inquiryId: varchar("inquiry_id").notNull(),
  quoteNumber: text("quote_number").notNull(),
  quoteName: text("quote_name"),
  quoteDate: text("quote_date").notNull(),
  validUntil: text("valid_until"),
  notes: text("notes"),
  status: text("status").default("draft"),
  adjustmentAmount: integer("adjustment_amount").default(0),
  adjustmentNote: text("adjustment_note"),
  discountType: text("discount_type").default("percent"),
  discountValue: integer("discount_value").default(0),
  discountTruncate: boolean("discount_truncate").default(true),
  discountTruncUnit: text("discount_trunc_unit").default("1000"),
  categoryDiscounts: text("category_discounts"), // JSON: {"ROBOT": 5, "FEEDER": 10}
  deliveryDays: integer("delivery_days"),
  // 해외(USD) 견적: 원화 기준가 ÷ 적용환율(기준환율 × (1 − 안전율%)) → 센트 미만 절사
  currency: text("currency").default("KRW"), // KRW | USD
  baseRate: numeric("base_rate", { precision: 10, scale: 2 }),
  safetyMargin: numeric("safety_margin", { precision: 5, scale: 2 }),
  appliedRate: numeric("applied_rate", { precision: 12, scale: 4 }),
  // USD 견적의 네고 할인액(USD). discountValue(정수)에는 기준환율 원화 환산액을 둔다
  discountValueFx: numeric("discount_value_fx", { precision: 14, scale: 2 }),
  createdAt: text("created_at").notNull(),
});

export const insertQuotationSchema = createInsertSchema(quotations).omit({ id: true });
export type InsertQuotation = z.infer<typeof insertQuotationSchema>;
export type Quotation = typeof quotations.$inferSelect;

export const quotationItems = pgTable("quotation_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  quotationId: varchar("quotation_id").notNull(),
  itemCode: text("item_code"),
  itemName: text("item_name").notNull(),
  spec: text("spec"),
  quantity: integer("quantity").notNull().default(1),
  costPrice: integer("cost_price").default(0),
  unitPrice: integer("unit_price").notNull().default(0),
  amount: integer("amount").notNull().default(0),
  category1: text("category1"),
  category2: text("category2"),
  sortOrder: integer("sort_order").default(0),
  isAdjustment: boolean("is_adjustment").default(false),
  // USD 견적용. unitPrice/amount(정수)는 원화 기준가·원화 환산액으로 계속 사용
  unitPriceFx: numeric("unit_price_fx", { precision: 14, scale: 2 }),
  discountRate: numeric("discount_rate", { precision: 5, scale: 2 }),
  amountFx: numeric("amount_fx", { precision: 14, scale: 2 }),
});

export const insertQuotationItemSchema = createInsertSchema(quotationItems).omit({ id: true });
export type InsertQuotationItem = z.infer<typeof insertQuotationItemSchema>;
export type QuotationItem = typeof quotationItems.$inferSelect;

export const contractTemplates = pgTable("contract_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  content: text("content").notNull(),
  isDefault: boolean("is_default").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertContractTemplateSchema = createInsertSchema(contractTemplates).omit({ id: true, createdAt: true });
export type InsertContractTemplate = z.infer<typeof insertContractTemplateSchema>;
export type ContractTemplate = typeof contractTemplates.$inferSelect;

export const companySettings = pgTable("company_settings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyName: text("company_name"),
  businessNumber: text("business_number"),
  representative: text("representative"),
  address: text("address"),
  phone: text("phone"),
  fax: text("fax"),
  email: text("email"),
  logoUrl: text("logo_url"),
  signatureUrl: text("signature_url"),
  logoData: text("logo_data"),
  signatureData: text("signature_data"),
  sealData: text("seal_data"), // 거래명세표 도장(data URL)
  bankInfo: text("bank_info"),
  autoCc: text("auto_cc"),
  emailTemplate: text("email_template"),
  quotationNotesTemplate: text("quotation_notes_template"),
  salesDefaultStaffId: varchar("sales_default_staff_id"),
  projectDefaultStaffId: varchar("project_default_staff_id"),
  poDefaultStaffId: varchar("po_default_staff_id"),
  financeDefaultStaffId: varchar("finance_default_staff_id"),
  poDefaultPaymentTerms: text("po_default_payment_terms"),
  poDefaultWarrantyTerms: text("po_default_warranty_terms"),
  poAutoCc: text("po_auto_cc"),
  poEmailTemplate: text("po_email_template"),
  poCalendarId: text("po_calendar_id"),
  website: text("website"),
  emailSubjectTemplate: text("email_subject_template"),
  quotationCategoryOrder: text("quotation_category_order"), // JSON: ["VISION SYSTEM","FEEDER","ROBOT","SERVICE"]
  quotationHeaderEn: text("quotation_header_en"), // 영문 견적서 좌상단 회사 정보 (여러 줄)
  quotationTermsEn: text("quotation_terms_en"), // 해외 인콰이어리 계약내용 기본값 (영문)
  quotationNotesTemplateEn: text("quotation_notes_template_en"), // 해외 견적 비고 기본값 ([Exclusions]/[Technical support])
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCompanySettingsSchema = createInsertSchema(companySettings).omit({ id: true, createdAt: true });
export type InsertCompanySettings = z.infer<typeof insertCompanySettingsSchema>;
export type CompanySettings = typeof companySettings.$inferSelect;

export const staff = pgTable("staff", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  department: text("department").notNull(),
  title: text("title"),
  email: text("email"),
  phone: text("phone"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertStaffSchema = createInsertSchema(staff).omit({ id: true, createdAt: true });
export type InsertStaff = z.infer<typeof insertStaffSchema>;
export type Staff = typeof staff.$inferSelect;

export const recurringExpenses = pgTable("recurring_expenses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  category: text("category").notNull(),
  description: text("description"),
  companyName: text("company_name"),
  amount: integer("amount").notNull(),
  frequency: text("frequency").default("monthly").notNull(),
  paymentDay: integer("payment_day").notNull(),
  weekday: integer("weekday"),
  paymentMonth: integer("payment_month"),
  isActive: text("is_active").default("true"),
  startDate: text("start_date"),
  endDate: text("end_date"),
  totalInstallments: integer("total_installments"),
  startInstallment: integer("start_installment").default(1),
  vendorId: varchar("vendor_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertRecurringExpenseSchema = createInsertSchema(recurringExpenses).omit({ id: true, createdAt: true });
export type InsertRecurringExpense = z.infer<typeof insertRecurringExpenseSchema>;
export type RecurringExpense = typeof recurringExpenses.$inferSelect;

export const telegramMemos = pgTable("telegram_memos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  messageId: integer("message_id").notNull(),
  text: text("text").notNull(),
  fromName: text("from_name"),
  chatId: text("chat_id"),
  isRead: boolean("is_read").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTelegramMemoSchema = createInsertSchema(telegramMemos).omit({ id: true, createdAt: true });
export type InsertTelegramMemo = z.infer<typeof insertTelegramMemoSchema>;
export type TelegramMemo = typeof telegramMemos.$inferSelect;

export interface CameraModel {
  id: string;
  brand: string;
  model: string;
  megaPixels: number;
  resolutionX: number;
  resolutionY: number;
  sensorWidth: number;
  sensorHeight: number;
  pixelSize: number;
}

export interface OpticsCalculation {
  fovX: number;
  fovY: number;
  inspectionArea: number;
  pixelSize: number;
  angleX: number;
  angleY: number;
  avgError: number;
  shapeErrorX: number;
  shapeErrorY: number;
  maxErrorX: number;
  maxErrorY: number;
  productsPerFov: number;
  coverage: number;
  efficiency: string;
}

export interface ToolCalibrationData {
  points: Array<{ x: number; y: number }>;
  results: {
    xOffset: number;
    yOffset: number;
    minRadius: number;
    avgRadius: number;
    maxRadius: number;
    deviation: number;
  };
}

export interface RobotCalibrationData {
  points: Array<{ index: number; imageX: number; imageY: number; robotX: number; robotY: number }>;
  results: {
    averageError: number;
    maxError: number;
    minError: number;
    rmsError: number;
    rotation: number;
    scale: number;
    homographyMatrix: number[][];
    pointErrors: Array<{
      index: number;
      error: number;
      errorX: number;
      errorY: number;
      transformedX: number;
      transformedY: number;
      originalX: number;
      originalY: number;
      robotX: number;
      robotY: number;
    }>;
    worstPointIndex: number;
    bestPointIndex: number;
    qualityGrade: string;
    recommendations: string[];
  };
}

export interface FeedingSpeedData {
  bowlDiameter?: number;
  trackWidth?: number;
  frequency?: number;
  amplitude?: number;
  partLength?: number;
  partWeight?: number;
  results: {
    feedingRate: number;
    efficiency: number;
    trackVelocity: number;
    partSpacing: number;
    powerConsumption: number;
    jamProbability: number;
  };
}

export const monthlyBalances = pgTable("monthly_balances", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  openingBalance: integer("opening_balance").notNull().default(0),
}, (table) => ({
  yearMonthIdx: uniqueIndex("monthly_balances_year_month_idx").on(table.year, table.month),
}));

export const insertMonthlyBalanceSchema = createInsertSchema(monthlyBalances).omit({ id: true });
export type InsertMonthlyBalance = z.infer<typeof insertMonthlyBalanceSchema>;
export type MonthlyBalance = typeof monthlyBalances.$inferSelect;

export const calendarEvents = pgTable("calendar_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  date: text("date").notNull(),
  endDate: text("end_date"),
  startTime: text("start_time"),
  endTime: text("end_time"),
  description: text("description"),
  color: text("color").default("purple"),
  completed: boolean("completed").default(false).notNull(),
  createdAt: text("created_at").notNull(),
});

export const insertCalendarEventSchema = createInsertSchema(calendarEvents).omit({ id: true });
export type InsertCalendarEvent = z.infer<typeof insertCalendarEventSchema>;
export type CalendarEvent = typeof calendarEvents.$inferSelect;

export const bankAccounts = pgTable("bank_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  bankName: text("bank_name").notNull().default("KB국민은행"),
  accountNumber: text("account_number"),
  accountAlias: text("account_alias").notNull(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBankAccountSchema = createInsertSchema(bankAccounts).omit({ id: true, createdAt: true });
export type InsertBankAccount = z.infer<typeof insertBankAccountSchema>;
export type BankAccount = typeof bankAccounts.$inferSelect;

export const bankTransactions = pgTable("bank_transactions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  accountId: varchar("account_id").notNull().references(() => bankAccounts.id),
  txDate: text("tx_date").notNull(),
  txTime: text("tx_time"),
  description: text("description"),
  counterparty: text("counterparty"),
  debitAmount: integer("debit_amount").default(0),
  creditAmount: integer("credit_amount").default(0),
  balance: integer("balance"),
  txCategory: text("tx_category"),
  matchStatus: text("match_status").default("unmatched"),
  matchedPaymentId: varchar("matched_payment_id"),
  matchedProjectId: varchar("matched_project_id"),
  matchedSalesInvoiceId: varchar("matched_sales_invoice_id"),
  matchedPurchaseInvoiceId: varchar("matched_purchase_invoice_id"),
  importBatch: text("import_batch"),
  importHash: text("import_hash"),
  memo: text("memo"),
  matchCategory: text("match_category"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBankTransactionSchema = createInsertSchema(bankTransactions).omit({ id: true, createdAt: true });
export type InsertBankTransaction = z.infer<typeof insertBankTransactionSchema>;
export type BankTransaction = typeof bankTransactions.$inferSelect;

// AI 비서 사용량 기록 (DB 반영은 수동 SQL: CREATE TABLE IF NOT EXISTS ai_usage_logs ...)
export const aiUsageLogs = pgTable("ai_usage_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  createdAt: timestamp("created_at").defaultNow(),
  feature: text("feature").default("assistant"),
  model: text("model"),
  inputTokens: integer("input_tokens").default(0),
  outputTokens: integer("output_tokens").default(0),
  cacheCreationTokens: integer("cache_creation_tokens").default(0),
  cacheReadTokens: integer("cache_read_tokens").default(0),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).default("0"),
});
export type AiUsageLog = typeof aiUsageLogs.$inferSelect;

// 거래명세표 (DB 반영은 server/statement-ddl.ts의 멱등 SQL)
export const deliveryStatements = pgTable("delivery_statements", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  clientKey: text("client_key"), // 같은 화면에서 두 번 저장되는 것을 막는 키
  projects: jsonb("projects").notNull(), // [{id, number, amount}] — amount = 이 명세표에서 그 프로젝트 몫
  customerId: varchar("customer_id"),
  customerName: text("customer_name").notNull(),
  customerAddress: text("customer_address"),
  customerPhone: text("customer_phone"),
  statementDate: text("statement_date").notNull(),
  workName: text("work_name"),
  workNo: text("work_no"),
  mode: text("mode").notNull().default("items"), // items | stage
  stage: text("stage"),
  supplyAmount: integer("supply_amount").notNull(),
  vatAmount: integer("vat_amount").notNull(),
  lines: jsonb("lines").notNull(), // 인쇄된 줄 그대로
  fileName: text("file_name"),
  onedriveWebUrl: text("onedrive_web_url"),
  onedriveError: text("onedrive_error"),
  emailedTo: text("emailed_to"),
  emailedAt: timestamp("emailed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export type DeliveryStatement = typeof deliveryStatements.$inferSelect;

// 이번에 납품한 품목·수량. 남은 수량 = 프로젝트 품목 수량 − 여기 합계
export const deliveryStatementItems = pgTable("delivery_statement_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  statementId: varchar("statement_id").notNull(),
  projectId: varchar("project_id"),
  sourceItemId: varchar("source_item_id"), // project_items.id (품목 없는 프로젝트는 quotation_items.id), 직접 입력은 NULL
  itemName: text("item_name").notNull(),
  spec: text("spec"),
  quantity: integer("quantity").notNull(),
  unitPrice: integer("unit_price").notNull().default(0),
  display: text("display").notNull().default("show"), // show | hide | omit | bundle
  sortOrder: integer("sort_order").default(0),
});

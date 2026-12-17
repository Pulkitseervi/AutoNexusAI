import { isUuid } from "../databaseErrors.js";

const maxUploadBytes = 50 * 1024 * 1024;
const revenueKinds = new Set(["service_sale", "parts_sale", "sales_return", "sales_credit_note"]);
const lineCategories = new Set(["parts", "engine_oil", "accessories", "labour", "other"]);
const allowedMimeTypes = new Map([
  ["pdf", "application/pdf"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["xls", "application/vnd.ms-excel"],
]);

function safeDatabaseFailure(response, error, fallback) {
  // Database error text can contain private document values, supplier amounts,
  // or constraint details. Keep it in logs as a code only and return a generic message.
  console.error("Financial database operation failed:", error?.code ?? "unknown");
  if (error?.code === "42501") return response.status(403).json({ error: "You do not have permission to perform this action." });
  if (error?.code === "P0002") return response.status(404).json({ error: "The requested financial record was not found." });
  if (error?.code === "23505" || error?.code === "55000") return response.status(409).json({ error: "The financial record conflicts with its current state." });
  if (["22023", "23503", "23514", "22P02"].includes(error?.code)) return response.status(400).json({ error: "Check the financial information and try again." });
  return response.status(500).json({ error: fallback });
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function reportRange(query, maxDays) {
  const today = new Date();
  const to = query.to ?? today.toISOString().slice(0, 10);
  const defaultFromDate = new Date(`${to}T00:00:00Z`);
  defaultFromDate.setUTCDate(defaultFromDate.getUTCDate() - 29);
  const from = query.from ?? defaultFromDate.toISOString().slice(0, 10);
  if (!validDate(from) || !validDate(to)) return null;
  const length = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
  return length >= 0 && length <= maxDays ? { from, to } : null;
}

function validateDraft(body, isAdmin) {
  const header = body?.header;
  const lines = body?.lines;
  if (!header || typeof header !== "object" || Array.isArray(header) || !Array.isArray(lines) || lines.length < 1 || lines.length > 500) {
    return "Add the financial record details and at least one line item.";
  }
  const kind = header.transactionKind;
  if (!(isAdmin ? ["service_sale", "parts_sale", "supplier_purchase", "operating_expense", "sales_return", "sales_credit_note", "purchase_return", "purchase_credit_note"].includes(kind) : revenueKinds.has(kind))) {
    return "This record type is not available to your account.";
  }
  if (!validDate(header.businessDate)) return "Enter a valid transaction date.";
  if (header.documentId != null && !isUuid(header.documentId)) return "The source document reference is invalid.";
  if (header.originalTransactionId != null && !isUuid(header.originalTransactionId)) return "The original transaction reference is invalid.";
  if (header.supplierId != null && !isUuid(header.supplierId)) return "The supplier reference is invalid.";
  if (typeof header.taxTreatment !== "string" || !["taxable", "exempt", "nil_rated", "non_gst", "pending"].includes(header.taxTreatment)) {
    return "Choose the GST treatment shown by the source information.";
  }
  if (typeof header.invoiceDiscountTotal !== "number" || !Number.isFinite(header.invoiceDiscountTotal) || header.invoiceDiscountTotal < 0) {
    return "Invoice discount must be a non-negative amount.";
  }
  for (const [index, line] of lines.entries()) {
    if (!line || !lineCategories.has(line.category) || typeof line.description !== "string" || !line.description.trim() || line.description.length > 500) {
      return `Line ${index + 1} needs a category and description.`;
    }
    if (typeof line.quantity !== "number" || !Number.isFinite(line.quantity) || line.quantity <= 0
      || typeof line.unitAmount !== "number" || !Number.isFinite(line.unitAmount) || line.unitAmount < 0
      || (line.lineDiscountAmount != null && (typeof line.lineDiscountAmount !== "number" || !Number.isFinite(line.lineDiscountAmount) || line.lineDiscountAmount < 0))) {
      return `Line ${index + 1} contains an invalid quantity or amount.`;
    }
    if (line.partId != null && !isUuid(line.partId)) return `Line ${index + 1} has an invalid part reference.`;
    if (!isAdmin && line.purchaseUnitCost != null) return "Purchase costs cannot be included in staff revenue records.";
    if (line.taxes != null && (!Array.isArray(line.taxes) || line.taxes.length > 4)) return `Line ${index + 1} has invalid tax details.`;
  }
  return null;
}

function safeRevenueLine(line) {
  return {
    line_id: line.line_id,
    line_number: line.line_number,
    line_category: line.line_category,
    accounting_category_text: line.accounting_category_text,
    description: line.description,
    part_id: line.part_id,
    part_number_snapshot: line.part_number_snapshot,
    quantity: line.quantity,
    unit_amount: line.unit_amount,
    line_discount_amount: line.line_discount_amount,
    discount_kind: line.discount_kind,
    invoice_discount_allocation: line.invoice_discount_allocation,
    taxable_amount: line.taxable_amount,
    source_locator: line.source_locator,
    confidence: line.confidence,
    taxes: line.financial_line_taxes ?? [],
  };
}

const employeeRevisionColumns = "revision_id,revision_number,revision_status,business_date,currency,invoice_reference,manufacturer_text,model_text,model_year,vehicle_registration_text,job_card_reference,service_description,customer_reference_text,line_subtotal,line_discount_total,invoice_discount_total,taxable_total,cgst_total,sgst_total,utgst_total,igst_total,grand_total,tax_treatment,cost_completeness,created_at,submitted_at";
const adminRevisionColumns = `${employeeRevisionColumns},supplier_id,supplier_name_snapshot,input_gst_eligibility,created_by,submitted_by`;
const employeeLineColumns = "line_id,revision_id,line_number,line_category,accounting_category_text,description,part_id,part_number_snapshot,quantity,unit_amount,line_discount_amount,discount_kind,invoice_discount_allocation,taxable_amount,source_locator,confidence,financial_line_taxes(component,rate_percent,taxable_base,tax_amount,source_locator)";
const adminLineColumns = employeeLineColumns;

async function loadTransaction(request, transactionId, admin = false) {
  let headerQuery = request.supabase.from("financial_transactions")
    .select("transaction_id,transaction_kind,source_mode,status,created_by,submitted_by,original_transaction_id,external_reference,created_at,submitted_at,voided_at,void_reason")
    .eq("transaction_id", transactionId).maybeSingle();
  const { data: transaction, error: transactionError } = await headerQuery;
  if (transactionError) return { error: transactionError };
  if (!transaction) return { data: null, error: null };
  const { data: revisions, error: revisionError } = await request.supabase
    .from("financial_transaction_revisions")
    .select(admin ? adminRevisionColumns : employeeRevisionColumns)
    .eq("transaction_id", transactionId)
    .order("revision_number", { ascending: true });
  if (revisionError) return { error: revisionError };
  const current = [...(revisions ?? [])].reverse().find((item) => item.revision_status === "submitted")
    ?? [...(revisions ?? [])].reverse()[0];
  if (!current) return { data: { ...transaction, revisions: [] }, error: null };
  const { data: lines, error: lineError } = await request.supabase.from("financial_transaction_lines")
    .select(admin ? adminLineColumns : employeeLineColumns)
    .eq("revision_id", current.revision_id).order("line_number", { ascending: true });
  if (lineError) return { error: lineError };
  let adminLines = lines ?? [];
  let documents = [];
  if (admin && adminLines.length) {
    const { data: costs, error: costError } = await request.supabase.from("financial_purchase_line_costs")
      .select("line_id,purchase_unit_cost").in("line_id", adminLines.map((line) => line.line_id));
    if (costError) return { error: costError };
    const costByLine = new Map((costs ?? []).map((cost) => [cost.line_id, cost.purchase_unit_cost]));
    adminLines = adminLines.map((line) => ({ ...line, purchase_unit_cost: costByLine.get(line.line_id) ?? null }));
  }
  if (admin) {
    const { data: links, error: linkError } = await request.supabase.from("financial_transaction_documents")
      .select("document_id,document_role").eq("revision_id", current.revision_id);
    if (linkError) return { error: linkError };
    const documentIds = (links ?? []).map((link) => link.document_id);
    if (documentIds.length) {
      const { data: linkedDocuments, error: documentError } = await request.supabase.from("financial_documents")
        .select("document_id,original_filename,mime_type,file_extension,byte_size,document_classification,processing_status,created_at")
        .in("document_id", documentIds);
      if (documentError) return { error: documentError };
      documents = (linkedDocuments ?? []).map((document) => ({
        ...document,
        document_role: links.find((link) => link.document_id === document.document_id)?.document_role ?? "source",
      }));
    }
  }
  const { data: invoiceTaxes, error: taxError } = await request.supabase.from("financial_revision_taxes")
    .select("component,rate_percent,taxable_base,tax_amount,source_locator")
    .eq("revision_id", current.revision_id);
  if (taxError) return { error: taxError };
  const revision = {
    ...current,
    lines: admin ? adminLines : (lines ?? []).map(safeRevenueLine),
    invoice_taxes: invoiceTaxes ?? [],
  };
  return { data: { ...transaction, revisions, current_revision: revision, ...(admin ? { documents } : {}) }, error: null };
}

export async function createUploadIntake(request, response) {
  const { filename, mimeType, size, sha256, idempotencyKey } = request.body ?? {};
  const extension = typeof filename === "string" ? filename.split(".").at(-1)?.toLowerCase() : "";
  if (typeof filename !== "string" || filename.length < 1 || filename.length > 255
    || /[\\/]/.test(filename) || !allowedMimeTypes.has(extension) || allowedMimeTypes.get(extension) !== mimeType
    || !Number.isInteger(size) || size < 1 || size > maxUploadBytes
    || typeof sha256 !== "string" || !/^[a-f\d]{64}$/i.test(sha256) || !isUuid(idempotencyKey)) {
    return response.status(400).json({ error: "Choose a supported PDF or Excel file up to 50 MB." });
  }
  const { data, error } = await request.supabase.rpc("create_financial_upload_intake", {
    p_idempotency_key: idempotencyKey,
    p_original_filename: filename,
    p_mime_type: mimeType,
    p_byte_size: size,
    p_sha256_checksum: sha256.toLowerCase(),
  });
  if (error) return safeDatabaseFailure(response, error, "Could not start the document upload.");
  return response.status(201).json(data);
}

export async function completeUpload(request, response) {
  if (!isUuid(request.params.documentId)) return response.status(400).json({ error: "Upload reference is invalid." });
  const { data, error } = await request.supabase.rpc("complete_financial_upload", { p_document_id: request.params.documentId });
  if (error) return safeDatabaseFailure(response, error, "Could not queue the uploaded document.");
  return response.json(data);
}

export async function getOwnUploads(request, response) {
  const { data, error } = await request.supabase.from("financial_upload_receipts")
    .select("receipt_id,document_id,safe_status,created_at,updated_at")
    .order("created_at", { ascending: false }).limit(100);
  if (error) return safeDatabaseFailure(response, error, "Could not load upload history.");
  return response.json({ items: data ?? [] });
}

export async function retryDocumentProcessing(request, response) {
  if (!isUuid(request.params.documentId)) return response.status(400).json({ error: "Document reference is invalid." });
  const { data, error } = await request.supabase.rpc("retry_financial_document_processing", {
    p_document_id: request.params.documentId,
  });
  if (error) return safeDatabaseFailure(response, error, "Could not retry document processing.");
  return response.json(data);
}

export async function getOwnReviewDrafts(request, response) {
  const { data, error } = await request.supabase.from("financial_review_drafts")
    .select("review_draft_id,document_id,draft_status,safe_payload,validation_issues,missing_fields,created_at,updated_at")
    .order("created_at", { ascending: false }).limit(100);
  if (error) return safeDatabaseFailure(response, error, "Could not load extraction reviews.");
  return response.json({ items: data ?? [] });
}

export async function getDocumentWorkerStatus(request, response) {
  const { data, error } = await request.supabase.rpc("get_financial_document_worker_status");
  if (error) return safeDatabaseFailure(response, error, "Could not load document worker status.");
  return response.json(data);
}

export async function createDraft(request, response) {
  const validationError = validateDraft(request.body, request.auth.role.key === "admin");
  if (validationError) return response.status(400).json({ error: validationError });
  const { header, lines, revisionTaxes = [], operationKey } = request.body;
  const transactionId = request.params.transactionId ?? request.body.transactionId ?? null;
  if (transactionId != null && !isUuid(transactionId)) return response.status(400).json({ error: "Transaction reference is invalid." });
  if (!isUuid(operationKey)) return response.status(400).json({ error: "A valid operation key is required." });
  const { data, error } = await request.supabase.rpc("save_financial_draft", {
    p_transaction_id: transactionId,
    p_operation_key: operationKey,
    p_header: header,
    p_lines: lines,
    p_revision_taxes: revisionTaxes,
  });
  if (error) return safeDatabaseFailure(response, error, "Could not save the financial draft.");
  return response.status(201).json(data);
}

export async function submitDraft(request, response) {
  if (!isUuid(request.params.revisionId)) return response.status(400).json({ error: "Revision reference is invalid." });
  const reason = typeof request.body?.reason === "string" ? request.body.reason.slice(0, 1000) : null;
  const { data, error } = await request.supabase.rpc("submit_financial_revision", {
    p_revision_id: request.params.revisionId,
    p_reason: reason,
  });
  if (error) return safeDatabaseFailure(response, error, "Could not submit the financial record.");
  return response.json(data);
}

export async function getTransactions(request, response) {
  const { data: headers, error } = await request.supabase.from("financial_transactions")
    .select("transaction_id,transaction_kind,source_mode,status,created_at,submitted_at,external_reference,original_transaction_id")
    .in("transaction_kind", [...revenueKinds]).order("created_at", { ascending: false }).limit(100);
  if (error) return safeDatabaseFailure(response, error, "Could not load revenue records.");
  if (!headers?.length) return response.json({ items: [] });
  const { data: revisions, error: revisionError } = await request.supabase.from("financial_transaction_revisions")
    .select(employeeRevisionColumns).in("transaction_id", headers.map((row) => row.transaction_id))
    .order("revision_number", { ascending: true });
  if (revisionError) return safeDatabaseFailure(response, revisionError, "Could not load revenue records.");
  const revisionByTransaction = new Map();
  for (const revision of revisions ?? []) {
    const current = revisionByTransaction.get(revision.transaction_id) ?? [];
    current.push(revision);
    revisionByTransaction.set(revision.transaction_id, current);
  }
  return response.json({ items: headers.map((header) => {
    const candidates = revisionByTransaction.get(header.transaction_id) ?? [];
    const current = [...candidates].reverse().find((revision) => revision.revision_status === "submitted") ?? candidates.at(-1) ?? null;
    return { ...header, current_revision: current };
  }) });
}

export async function getTransaction(request, response) {
  if (!isUuid(request.params.transactionId)) return response.status(400).json({ error: "Transaction reference is invalid." });
  const loaded = await loadTransaction(request, request.params.transactionId, request.auth.role.key === "admin");
  if (loaded.error) return safeDatabaseFailure(response, loaded.error, "Could not load the financial record.");
  if (!loaded.data) return response.status(404).json({ error: "The financial record was not found." });
  if (request.auth.role.key !== "admin" && !revenueKinds.has(loaded.data.transaction_kind)) {
    return response.status(404).json({ error: "The financial record was not found." });
  }
  return response.json(loaded.data);
}

export async function recordPayment(request, response) {
  const transactionId = request.params.transactionId;
  const { amount, method, paidAt, reference, idempotencyKey } = request.body ?? {};
  const requestedKind = request.body?.kind ?? "receipt";
  const isAdmin = request.auth.role.key === "admin";
  if (requestedKind !== "receipt" && !(isAdmin && requestedKind === "supplier_payment")) {
    return response.status(403).json({ error: "You do not have permission to record this payment." });
  }
  if (!isUuid(transactionId) || !isUuid(idempotencyKey) || typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0
    || !["cash", "upi", "card", "bank_transfer", "other"].includes(method)
    || typeof paidAt !== "string" || Number.isNaN(Date.parse(paidAt))) {
    return response.status(400).json({ error: "Payment details are not valid." });
  }
  const { data, error } = await request.supabase.rpc("record_financial_payment", {
    p_transaction_id: transactionId,
    p_idempotency_key: idempotencyKey,
    p_amount: amount,
    p_payment_kind: requestedKind,
    p_payment_method: method,
    p_paid_at: paidAt,
    p_reference_text: typeof reference === "string" ? reference.slice(0, 160) : null,
    p_reverses_payment_id: null,
  });
  if (error) return safeDatabaseFailure(response, error, "Could not record the payment.");
  return response.status(201).json(data);
}

export async function getPayments(request, response) {
  if (!isUuid(request.params.transactionId)) return response.status(400).json({ error: "Transaction reference is invalid." });
  const { data, error } = await request.supabase.from("financial_payments")
    .select("payment_id,payment_kind,payment_method,amount,currency,paid_at,reference_text,created_by,created_at,reverses_payment_id")
    .eq("transaction_id", request.params.transactionId).order("paid_at", { ascending: true });
  if (error) return safeDatabaseFailure(response, error, "Could not load payment information.");
  return response.json({ items: data ?? [] });
}

export async function reversePayment(request, response) {
  const transactionId = request.params.transactionId;
  const { amount, method, paidAt, reference, paymentId, kind = "refund", idempotencyKey } = request.body ?? {};
  if (!isUuid(transactionId) || !isUuid(paymentId) || !isUuid(idempotencyKey)
    || typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0
    || !["cash", "upi", "card", "bank_transfer", "other"].includes(method)
    || !["refund", "reversal"].includes(kind)
    || typeof paidAt !== "string" || Number.isNaN(Date.parse(paidAt))) {
    return response.status(400).json({ error: "Reversal details are not valid." });
  }
  const { data, error } = await request.supabase.rpc("record_financial_payment", {
    p_transaction_id: transactionId,
    p_idempotency_key: idempotencyKey,
    p_amount: amount,
    p_payment_kind: kind,
    p_payment_method: method,
    p_paid_at: paidAt,
    p_reference_text: typeof reference === "string" ? reference.slice(0, 160) : null,
    p_reverses_payment_id: paymentId,
  });
  if (error) return safeDatabaseFailure(response, error, "Could not reverse the payment.");
  return response.status(201).json(data);
}

export async function getEmployeeReport(request, response) {
  const range = reportRange(request.query, 366);
  if (!range) return response.status(400).json({ error: "Choose a valid date range of up to 367 days." });
  const { data, error } = await request.supabase.rpc("get_employee_revenue_report", { p_from: range.from, p_to: range.to });
  if (error) return safeDatabaseFailure(response, error, "Could not load revenue reporting.");
  return response.json(data);
}

export async function getAdminReport(request, response) {
  const range = reportRange(request.query, 3660);
  if (!range) return response.status(400).json({ error: "Choose a valid date range." });
  const { data, error } = await request.supabase.rpc("get_admin_financial_report", { p_from: range.from, p_to: range.to });
  if (error) return safeDatabaseFailure(response, error, "Could not load financial reporting.");
  return response.json(data);
}

export async function getAdminTransactions(request, response) {
  const { data: headers, error } = await request.supabase.from("financial_transactions")
    .select("transaction_id,transaction_kind,source_mode,status,created_by,submitted_by,original_transaction_id,external_reference,created_at,submitted_at,voided_at,void_reason")
    .order("created_at", { ascending: false }).limit(200);
  if (error) return safeDatabaseFailure(response, error, "Could not load financial records.");
  if (!headers?.length) return response.json({ items: [] });
  const { data: revisions, error: revisionError } = await request.supabase.from("financial_transaction_revisions")
    .select(adminRevisionColumns).in("transaction_id", headers.map((row) => row.transaction_id))
    .order("revision_number", { ascending: true });
  if (revisionError) return safeDatabaseFailure(response, revisionError, "Could not load financial records.");
  const actors = [...new Set((headers ?? []).flatMap((row) => [row.created_by, row.submitted_by]).filter(Boolean))];
  const { data: profiles, error: profilesError } = actors.length
    ? await request.supabase.from("profiles").select("user_id,display_name").in("user_id", actors)
    : { data: [], error: null };
  if (profilesError) return safeDatabaseFailure(response, profilesError, "Could not load financial records.");
  const nameByActor = new Map((profiles ?? []).map((profile) => [profile.user_id, profile.display_name || profile.user_id.slice(0, 8)]));
  const revisionByTransaction = new Map();
  for (const revision of revisions ?? []) {
    const current = revisionByTransaction.get(revision.transaction_id) ?? [];
    current.push(revision);
    revisionByTransaction.set(revision.transaction_id, current);
  }
  return response.json({ items: headers.map((header) => {
    const candidates = revisionByTransaction.get(header.transaction_id) ?? [];
    const current = [...candidates].reverse().find((revision) => revision.revision_status === "submitted") ?? candidates.at(-1) ?? null;
    return { ...header, created_by_name: nameByActor.get(header.created_by) ?? "Unknown staff", submitted_by_name: nameByActor.get(header.submitted_by) ?? null, current_revision: current };
  }) });
}

export async function getAuditHistory(request, response) {
  if (!isUuid(request.params.transactionId)) return response.status(400).json({ error: "Transaction reference is invalid." });
  const { data, error } = await request.supabase.from("financial_audit_events")
    .select("audit_event_id,transaction_id,revision_id,document_id,actor_id,event_type,reason,details,occurred_at")
    .eq("transaction_id", request.params.transactionId).order("occurred_at", { ascending: false }).limit(200);
  if (error) return safeDatabaseFailure(response, error, "Could not load financial audit history.");
  return response.json({ items: data ?? [] });
}

export async function voidTransaction(request, response) {
  if (!isUuid(request.params.transactionId) || typeof request.body?.reason !== "string" || !request.body.reason.trim()) {
    return response.status(400).json({ error: "Enter a reason for voiding this transaction." });
  }
  const { data, error } = await request.supabase.rpc("void_financial_transaction", {
    p_transaction_id: request.params.transactionId,
    p_reason: request.body.reason.slice(0, 1000),
  });
  if (error) return safeDatabaseFailure(response, error, "Could not void the financial record.");
  return response.json(data);
}

export async function listAdminDocuments(request, response) {
  const { data, error } = await request.supabase.from("financial_documents")
    .select("document_id,uploaded_by,original_filename,mime_type,file_extension,byte_size,sha256_checksum,document_classification,classification_confidence,processing_status,restricted,duplicate_of_document_id,created_at,processed_at")
    .order("created_at", { ascending: false }).limit(200);
  if (error) return safeDatabaseFailure(response, error, "Could not load financial documents.");
  const actors = [...new Set((data ?? []).map((document) => document.uploaded_by).filter(Boolean))];
  const { data: profiles, error: profilesError } = actors.length
    ? await request.supabase.from("profiles").select("user_id,display_name").in("user_id", actors)
    : { data: [], error: null };
  if (profilesError) return safeDatabaseFailure(response, profilesError, "Could not load financial documents.");
  const nameByActor = new Map((profiles ?? []).map((profile) => [profile.user_id, profile.display_name || profile.user_id.slice(0, 8)]));
  return response.json({ items: (data ?? []).map((document) => ({
    ...document, uploaded_by_name: nameByActor.get(document.uploaded_by) ?? "Unknown staff",
  })) });
}

export async function getExtractions(request, response) {
  if (!isUuid(request.params.documentId)) return response.status(400).json({ error: "Document reference is invalid." });
  const { data, error } = await request.supabase.from("financial_extraction_runs")
    .select("extraction_run_id,document_id,attempt_number,processor_name,processor_version,classification,raw_extracted_json,validation_json,safe_error_code,started_at,finished_at")
    .eq("document_id", request.params.documentId).order("attempt_number", { ascending: false }).limit(20);
  if (error) return safeDatabaseFailure(response, error, "Could not load document extraction history.");
  return response.json({ items: data ?? [] });
}

export async function downloadRevenueDocument(request, response) {
  if (!isUuid(request.params.documentId)) return response.status(400).json({ error: "Document reference is invalid." });
  const { data: storagePath, error: pathError } = await request.supabase.rpc("get_financial_document_download_path", {
    p_document_id: request.params.documentId,
  });
  if (pathError) return safeDatabaseFailure(response, pathError, "Could not access the source document.");
  if (typeof storagePath !== "string" || !storagePath) return response.status(404).json({ error: "The document was not found." });
  const { data, error } = await request.supabase.storage.from("financial-documents").createSignedUrl(storagePath, 60);
  if (error || !data?.signedUrl) {
    console.error("Financial document link creation failed:", error?.statusCode ?? "unknown");
    return response.status(error?.statusCode === "404" ? 404 : 403).json({ error: "The document is not available to this account." });
  }
  return response.json({ url: data.signedUrl, expiresInSeconds: 60 });
}

export async function getDocumentExceptions(request, response) {
  const { data: jobs, error: jobsError } = await request.supabase.from("financial_processing_jobs")
    .select("job_id,document_id,status,attempt_count,max_attempts,last_error_code,created_at,completed_at")
    .in("status", ["exception", "failed"]).order("created_at", { ascending: false }).limit(100);
  if (jobsError) return safeDatabaseFailure(response, jobsError, "Could not load document exceptions.");
  const documentIds = [...new Set((jobs ?? []).map((job) => job.document_id))];
  if (!documentIds.length) return response.json({ items: [] });
  const { data: docs, error: docsError } = await request.supabase.from("financial_documents")
    .select("document_id,original_filename,document_classification,processing_status,created_at")
    .in("document_id", documentIds);
  if (docsError) return safeDatabaseFailure(response, docsError, "Could not load document exceptions.");
  const byId = new Map((docs ?? []).map((doc) => [doc.document_id, doc]));
  return response.json({ items: (jobs ?? []).map((job) => ({ ...job, document: byId.get(job.document_id) ?? null })) });
}

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Field, Notice, inputClassName } from "./ui.jsx";
import { apiRequest } from "../lib/api.js";

const categories = [
  ["parts", "Spare parts"],
  ["engine_oil", "Engine oil"],
  ["accessories", "Accessories"],
  ["labour", "Labour"],
  ["other", "Other charges"],
];
const gstTreatments = [
  ["pending", "Not confirmed yet"],
  ["taxable", "GST charged"],
  ["exempt", "Exempt"],
  ["nil_rated", "Nil rated"],
  ["non_gst", "Not under GST"],
];
const transactionKinds = [
  ["service_sale", "Service / job-card sale"],
  ["parts_sale", "Spare-parts-only sale"],
  ["supplier_purchase", "Supplier inventory purchase"],
  ["operating_expense", "Operating expense"],
  ["sales_return", "Sales return"],
  ["sales_credit_note", "Sales credit note"],
  ["purchase_return", "Purchase return"],
  ["purchase_credit_note", "Purchase credit note"],
];
const taxComponents = ["CGST", "SGST", "UTGST", "IGST"];

function todayLocal() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function money(value) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(toNumber(value));
}

function cleanLine(line, index) {
  const requiresExplicitValues = line.requiresExplicitValues ?? false;
  return {
    localId: line.localId ?? crypto.randomUUID(),
    category: line.category ?? line.line_category ?? (requiresExplicitValues ? "" : "parts"),
    description: line.description ?? "",
    accountingCategory: line.accountingCategory ?? line.accounting_category_text ?? "",
    partId: line.partId ?? line.part_id ?? "",
    partNumber: line.partNumber ?? line.part_number_snapshot ?? "",
    quantity: line.quantity == null ? (requiresExplicitValues ? "" : "1") : String(line.quantity),
    unitAmount: line.unitAmount == null ? (line.unit_amount == null ? "" : String(line.unit_amount)) : String(line.unitAmount),
    lineDiscountAmount: line.lineDiscountAmount == null
      ? (line.line_discount_amount == null ? (requiresExplicitValues ? "" : "0") : String(line.line_discount_amount))
      : String(line.lineDiscountAmount),
    discountKind: line.discountKind ?? line.discount_kind ?? "none",
    purchaseUnitCost: line.purchaseUnitCost == null ? (line.purchase_unit_cost == null ? "" : String(line.purchase_unit_cost)) : String(line.purchaseUnitCost),
    confidence: line.confidence ?? null,
    sourceLocator: line.sourceLocator ?? line.source_locator ?? {},
    taxes: (line.taxes ?? line.financial_line_taxes ?? []).map((tax) => ({
      localId: crypto.randomUUID(),
      component: tax.component,
      ratePercent: String(tax.ratePercent ?? tax.rate_percent ?? ""),
      taxAmount: String(tax.taxAmount ?? tax.tax_amount ?? ""),
      sourceLocator: tax.sourceLocator ?? tax.source_locator ?? {},
    })),
  };
}

function initialHeader(record, isAdmin) {
  const value = record?.header ?? record?.current_revision ?? record ?? {};
  const documentMode = (record?.sourceMode ?? record?.source_mode) === "document";
  const invoiceDiscount = value.invoiceDiscountTotal ?? value.invoice_discount_total;
  return {
    transactionKind: record == null ? "service_sale" : (record.transactionKind ?? record.transaction_kind ?? value.transaction_kind ?? ""),
    sourceMode: record?.sourceMode ?? record?.source_mode ?? "manual",
    documentId: record?.documentId ?? value.documentId ?? "",
    originalTransactionId: record?.originalTransactionId ?? record?.original_transaction_id ?? "",
    businessDate: value.businessDate ?? value.business_date ?? (documentMode ? "" : todayLocal()),
    invoiceReference: value.invoiceReference ?? value.invoice_reference ?? record?.external_reference ?? "",
    manufacturer: value.manufacturer ?? value.manufacturer_text ?? "",
    model: value.model ?? value.model_text ?? "",
    modelYear: value.modelYear ?? value.model_year ?? "",
    vehicleRegistration: value.vehicleRegistration ?? value.vehicle_registration_text ?? "",
    jobCardReference: value.jobCardReference ?? value.job_card_reference ?? "",
    serviceDescription: value.serviceDescription ?? value.service_description ?? "",
    customerReference: value.customerReference ?? value.customer_reference_text ?? "",
    supplierId: value.supplierId ?? value.supplier_id ?? "",
    supplierName: value.supplierName ?? value.supplier_name_snapshot ?? "",
    taxTreatment: value.taxTreatment ?? value.tax_treatment ?? "pending",
    inputGstEligibility: value.inputGstEligibility ?? value.input_gst_eligibility ?? (isAdmin ? "pending" : "not_applicable"),
    invoiceDiscountTotal: invoiceDiscount == null ? (documentMode ? "" : "0") : String(invoiceDiscount),
  };
}

function safePayloadToRecord(payload) {
  return {
    transactionKind: payload.transactionKind ?? payload.transaction_kind ?? "",
    sourceMode: "document",
    documentId: payload.documentId,
    header: payload.header ?? {},
    lines: (payload.lines ?? []).map((line) => ({ ...line, requiresExplicitValues: true })),
    revisionTaxes: payload.revision_taxes ?? payload.revisionTaxes ?? [],
    documentTotal: payload.header?.document_total ?? null,
    missingFields: payload.missing_fields ?? [],
    validationIssues: payload.validation_issues ?? [],
  };
}

function FieldSet({ label, htmlFor, children, className = "", hint }) {
  return <Field className={className} hint={hint} htmlFor={htmlFor} label={label}>{children}</Field>;
}

export default function FinancialEntryForm({
  isAdmin = false,
  initial = null,
  parts = [],
  onSaved,
  onSubmitted,
  onCancel,
}) {
  const [transactionId, setTransactionId] = useState(initial?.transactionId ?? initial?.transaction_id ?? null);
  const [revisionId, setRevisionId] = useState(initial?.revisionId ?? null);
  const [header, setHeader] = useState(() => initialHeader(initial, isAdmin));
  const [lines, setLines] = useState(() => (initial?.lines ?? initial?.current_revision?.lines ?? []).map(cleanLine));
  const [revisionTaxes, setRevisionTaxes] = useState(() => (initial?.revisionTaxes ?? initial?.revision_taxes ?? initial?.current_revision?.invoice_taxes ?? []).map((tax) => ({
    localId: crypto.randomUUID(),
    component: tax.component,
    ratePercent: String(tax.ratePercent ?? tax.rate_percent ?? ""),
    taxAmount: String(tax.taxAmount ?? tax.tax_amount ?? ""),
    sourceLocator: tax.sourceLocator ?? tax.source_locator ?? {},
  })));
  const [dirty, setDirty] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pendingOperationKey = useRef(null);

  function operationKey() {
    pendingOperationKey.current ??= crypto.randomUUID();
    return pendingOperationKey.current;
  }

  function markDirty() {
    pendingOperationKey.current = null;
    setDirty(true);
  }

  useEffect(() => {
    if (!initial) return;
    const record = initial.safe_payload ? safePayloadToRecord(initial.safe_payload) : initial;
    setTransactionId(initial.transactionId ?? initial.transaction_id ?? null);
    setRevisionId(initial.revisionId ?? null);
    setHeader(initialHeader(record, isAdmin));
    setLines((record.lines ?? record.current_revision?.lines ?? []).map(cleanLine));
    setRevisionTaxes((record.revisionTaxes ?? record.revision_taxes ?? record.current_revision?.invoice_taxes ?? []).map((tax) => ({
      localId: crypto.randomUUID(), component: tax.component,
      ratePercent: String(tax.ratePercent ?? tax.rate_percent ?? ""),
      taxAmount: String(tax.taxAmount ?? tax.tax_amount ?? ""),
      sourceLocator: tax.sourceLocator ?? tax.source_locator ?? {},
    })));
    pendingOperationKey.current = null;
    setDirty(true);
    setError("");
    setNotice("");
  }, [initial, isAdmin]);

  const computed = useMemo(() => {
    const rows = lines.map((line) => {
      const quantity = toNumber(line.quantity);
      const unit = toNumber(line.unitAmount);
      const gross = Math.round(quantity * unit * 100) / 100;
      const net = Math.max(0, gross - toNumber(line.lineDiscountAmount));
      return { ...line, gross, net };
    });
    const subtotal = rows.reduce((sum, line) => sum + line.gross, 0);
    const lineDiscounts = rows.reduce((sum, line) => sum + toNumber(line.lineDiscountAmount), 0);
    const beforeInvoiceDiscount = rows.reduce((sum, line) => sum + line.net, 0);
    const invoiceDiscount = toNumber(header.invoiceDiscountTotal);
    const taxable = Math.max(0, beforeInvoiceDiscount - invoiceDiscount);
    const lineTax = rows.reduce((sum, line) => sum + line.taxes.reduce((inner, tax) => inner + toNumber(tax.taxAmount), 0), 0);
    const invoiceTax = revisionTaxes.reduce((sum, tax) => sum + toNumber(tax.taxAmount), 0);
    return { rows, subtotal, lineDiscounts, invoiceDiscount, taxable, tax: lineTax + invoiceTax, total: taxable + lineTax + invoiceTax };
  }, [header.invoiceDiscountTotal, lines, revisionTaxes]);

  const currentKind = header.transactionKind;
  const isPurchase = currentKind === "supplier_purchase" || currentKind === "purchase_return" || currentKind === "purchase_credit_note";
  const isExpense = currentKind === "operating_expense";
  const isReturn = ["sales_return", "sales_credit_note", "purchase_return", "purchase_credit_note"].includes(currentKind);

  function changeHeader(field, value) {
    setHeader((current) => ({ ...current, [field]: value }));
    markDirty();
  }

  function changeLine(index, field, value) {
    setLines((current) => current.map((line, lineIndex) => lineIndex === index ? { ...line, [field]: value } : line));
    markDirty();
  }

  function addLine() {
    setLines((current) => [...current, cleanLine({ quantity: 1, lineDiscountAmount: 0, category: isExpense ? "other" : "parts" })]);
    markDirty();
  }

  function removeLine(index) {
    setLines((current) => current.filter((_line, lineIndex) => lineIndex !== index));
    markDirty();
  }

  function addTax(onLineIndex = null) {
    const tax = { localId: crypto.randomUUID(), component: "CGST", ratePercent: "", taxAmount: "", sourceLocator: {} };
    if (onLineIndex == null) setRevisionTaxes((current) => [...current, tax]);
    else setLines((current) => current.map((line, index) => index === onLineIndex ? { ...line, taxes: [...line.taxes, tax] } : line));
    markDirty();
  }

  function changeTax(field, value, lineIndex = null, taxId = null) {
    if (lineIndex == null) {
      setRevisionTaxes((current) => current.map((tax) => tax.localId === taxId ? { ...tax, [field]: value } : tax));
    } else {
      setLines((current) => current.map((line, index) => index === lineIndex
        ? { ...line, taxes: line.taxes.map((tax) => tax.localId === taxId ? { ...tax, [field]: value } : tax) }
        : line));
    }
    markDirty();
  }

  function removeTax(taxId, lineIndex = null) {
    if (lineIndex == null) setRevisionTaxes((current) => current.filter((tax) => tax.localId !== taxId));
    else setLines((current) => current.map((line, index) => index === lineIndex
      ? { ...line, taxes: line.taxes.filter((tax) => tax.localId !== taxId) }
      : line));
    markDirty();
  }

  function getTaxableBase(lineIndex = null) {
    if (lineIndex != null) {
      const row = computed.rows[lineIndex];
      const lineSubtotal = computed.rows.reduce((sum, item) => sum + item.net, 0);
      const invoiceDiscount = computed.invoiceDiscount;
      const allocation = lineIndex === computed.rows.length - 1
        ? invoiceDiscount - computed.rows.slice(0, -1).reduce((sum, item) => sum + (lineSubtotal ? Math.round(invoiceDiscount * item.net / lineSubtotal * 100) / 100 : 0), 0)
        : (lineSubtotal ? Math.round(invoiceDiscount * row.net / lineSubtotal * 100) / 100 : 0);
      return Math.max(0, row.net - allocation);
    }
    return computed.taxable;
  }

  function assemblePayload() {
    const cleanHeader = {
      ...header,
      invoiceDiscountTotal: toNumber(header.invoiceDiscountTotal),
      modelYear: header.modelYear ? Number(header.modelYear) : null,
      documentId: header.documentId || null,
      originalTransactionId: header.originalTransactionId || null,
      supplierId: header.supplierId || null,
      sourceMode: header.sourceMode || "manual",
    };
    const cleanLines = lines.map((line, index) => ({
      category: line.category,
      accountingCategory: line.accountingCategory || null,
      description: line.description.trim(),
      partId: line.partId || null,
      partNumber: line.partNumber.trim() || null,
      quantity: Number(line.quantity),
      unitAmount: Number(line.unitAmount),
      lineDiscountAmount: toNumber(line.lineDiscountAmount),
      discountKind: line.discountKind,
      purchaseUnitCost: isPurchase && isAdmin && line.purchaseUnitCost !== "" ? Number(line.purchaseUnitCost) : null,
      confidence: line.confidence,
      sourceLocator: line.sourceLocator ?? {},
      taxes: line.taxes.map((tax) => ({
        component: tax.component,
        ratePercent: Number(tax.ratePercent),
        taxableBase: Number(getTaxableBase(index).toFixed(2)),
        taxAmount: Number(tax.taxAmount),
        sourceLocator: tax.sourceLocator ?? {},
      })),
    }));
    const cleanRevisionTaxes = revisionTaxes.map((tax) => ({
      component: tax.component,
      ratePercent: Number(tax.ratePercent),
      taxableBase: Number(getTaxableBase().toFixed(2)),
      taxAmount: Number(tax.taxAmount),
      sourceLocator: tax.sourceLocator ?? {},
    }));
    return { header: cleanHeader, lines: cleanLines, revisionTaxes: cleanRevisionTaxes };
  }

  async function saveDraft() {
    setError("");
    setNotice("");
    if (!header.businessDate || header.invoiceDiscountTotal === "") {
      setError("Confirm the transaction date and invoice discount from the source before saving.");
      return null;
    }
    if (!lines.length || lines.some((line) => !line.category || !line.description.trim()
      || !line.quantity || line.unitAmount === "" || line.lineDiscountAmount === "")) {
      setError("Confirm the category, description, quantity, amount and line discount for every item before saving. Enter 0 when no discount applies.");
      return null;
    }
    if (lines.some((line) => line.taxes.some((tax) => tax.ratePercent === "" || tax.taxAmount === ""))
      || revisionTaxes.some((tax) => tax.ratePercent === "" || tax.taxAmount === "")) {
      setError("Complete each GST rate and amount or remove the unfinished tax component.");
      return null;
    }
    setBusy(true);
    try {
      const payload = assemblePayload();
      const saved = await apiRequest(transactionId ? `/api/financial/drafts/${transactionId}` : "/api/financial/drafts", {
        method: transactionId ? "PATCH" : "POST",
        body: { ...payload, operationKey: operationKey() },
      });
      pendingOperationKey.current = null;
      setTransactionId(saved.transactionId);
      setRevisionId(saved.revisionId);
      setDirty(false);
      setNotice("Draft saved. Review the figures and submit when they are verified.");
      onSaved?.(saved);
      return saved;
    } catch (saveError) {
      setError(saveError.message || "Could not save the financial draft.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function submitRecord() {
    setError("");
    setNotice("");
    if (header.taxTreatment === "pending") {
      setError("Confirm the GST treatment from the source information before submitting.");
      return;
    }
    if (!header.transactionKind) {
      setError("Choose whether this is a service sale or a spare-parts-only sale.");
      return;
    }
    if (!header.businessDate || header.invoiceDiscountTotal === "") {
      setError("Confirm the transaction date and invoice discount from the source before submitting.");
      return;
    }
    if (!lines.length || lines.some((line) => !line.category || !line.description.trim()
      || !line.quantity || line.unitAmount === "" || line.lineDiscountAmount === "")) {
      setError("Confirm the category, description, quantity, amount and line discount for every item before submitting. Enter 0 when no discount applies.");
      return;
    }
    if (lines.some((line) => line.taxes.some((tax) => tax.ratePercent === "" || tax.taxAmount === ""))
      || revisionTaxes.some((tax) => tax.ratePercent === "" || tax.taxAmount === "")) {
      setError("Complete each GST rate and amount or remove the unfinished tax component.");
      return;
    }
    if (header.taxTreatment === "taxable" && lines.every((line) => line.taxes.length === 0) && revisionTaxes.length === 0) {
      setError("Add the GST components and rates shown on the source document.");
      return;
    }
    if (isReturn && !header.originalTransactionId) {
      setNotice("No original record is linked. The return will remain traceable as a separate record; Admin may need to adjust inventory costs.");
    }
    setBusy(true);
    try {
      let activeRevisionId = revisionId;
      if (!activeRevisionId || dirty) {
        const payload = assemblePayload();
        const saved = await apiRequest(transactionId ? `/api/financial/drafts/${transactionId}` : "/api/financial/drafts", {
          method: transactionId ? "PATCH" : "POST",
          body: { ...payload, operationKey: operationKey() },
        });
        pendingOperationKey.current = null;
        setTransactionId(saved.transactionId);
        activeRevisionId = saved.revisionId;
        setRevisionId(activeRevisionId);
        setDirty(false);
      }
      const result = await apiRequest(`/api/financial/drafts/${activeRevisionId}/submit`, {
        method: "POST",
        body: { reason: isAdmin && initial?.status === "submitted" ? "Admin correction recorded as a new revision." : undefined },
      });
      setDirty(false);
      setNotice("Submitted. The validated record is now included in financial reporting.");
      onSubmitted?.(result);
    } catch (submitError) {
      setError(submitError.message || "Could not submit the financial record.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); submitRecord(); }}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {notice ? <Notice tone="success">{notice}</Notice> : null}
      {initial?.missing_fields?.length || initial?.safe_payload?.missing_fields?.length ? <Notice tone="warning">
        Missing source fields: {(initial.missing_fields ?? initial.safe_payload?.missing_fields ?? []).join(", ")}. Fill only what is supported by the source.
      </Notice> : null}
      {initial?.validation_issues?.length || initial?.safe_payload?.validation_issues?.length ? <Notice tone="warning">
        Review checks: {(initial.validation_issues ?? initial.safe_payload?.validation_issues ?? []).join(", ")}. Correct any arithmetic or extraction issues before submitting.
      </Notice> : null}
      {initial?.documentTotal != null && Math.abs(computed.total - Number(initial.documentTotal)) > 0.05
        || initial?.safe_payload?.header?.document_total != null && Math.abs(computed.total - Number(initial.safe_payload.header.document_total)) > 0.05
        ? <Notice tone="warning">The calculated total differs from the extracted document total. Recheck quantities, discounts and GST components.</Notice> : null}

      <section className="rounded-2xl border border-neutral-border bg-white p-4 sm:p-5">
        <h3 className="text-sm font-semibold text-charcoal">Record details</h3>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <FieldSet label="Transaction type" htmlFor="financial-kind">
            <select className={inputClassName} id="financial-kind" onChange={(event) => changeHeader("transactionKind", event.target.value)} value={header.transactionKind}>
              {!isAdmin ? <><option value="">Choose a sale type</option><option value="service_sale">Service / job-card sale</option><option value="parts_sale">Spare-parts-only sale</option></>
                : transactionKinds.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </FieldSet>
          <FieldSet label="Transaction date" htmlFor="financial-date">
            <input className={inputClassName} id="financial-date" onChange={(event) => changeHeader("businessDate", event.target.value)} required type="date" value={header.businessDate} />
          </FieldSet>
          <FieldSet label="Invoice / job-card reference" htmlFor="financial-reference">
            <input className={inputClassName} id="financial-reference" maxLength={160} onChange={(event) => changeHeader("invoiceReference", event.target.value)} value={header.invoiceReference} />
          </FieldSet>
          {isPurchase ? <>
            <FieldSet label="Supplier name" htmlFor="financial-supplier-name">
              <input className={inputClassName} id="financial-supplier-name" maxLength={160} onChange={(event) => changeHeader("supplierName", event.target.value)} value={header.supplierName} />
            </FieldSet>
            {isAdmin ? <FieldSet label="Supplier record (optional)" htmlFor="financial-supplier-id">
              <input className={inputClassName} id="financial-supplier-id" onChange={(event) => changeHeader("supplierId", event.target.value)} placeholder="Existing supplier UUID" value={header.supplierId} />
            </FieldSet> : null}
            <FieldSet label="Input GST eligibility" htmlFor="financial-input-gst">
              <select className={inputClassName} id="financial-input-gst" onChange={(event) => changeHeader("inputGstEligibility", event.target.value)} value={header.inputGstEligibility}>
                <option value="pending">Not confirmed</option>
                <option value="eligible_confirmed">Eligible (confirmed)</option>
                <option value="ineligible_confirmed">Ineligible (confirmed)</option>
                <option value="not_applicable">Not applicable</option>
              </select>
            </FieldSet>
          </> : null}
          {isReturn ? <FieldSet label="Original transaction ID (optional)" htmlFor="financial-original">
            <input className={inputClassName} id="financial-original" onChange={(event) => changeHeader("originalTransactionId", event.target.value)} placeholder="Link the original sale or purchase when known" value={header.originalTransactionId} />
          </FieldSet> : null}
        </div>
      </section>

      {!isPurchase && !isExpense ? <section className="rounded-2xl border border-neutral-border bg-white p-4 sm:p-5">
        <h3 className="text-sm font-semibold text-charcoal">Vehicle and service (optional)</h3>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <FieldSet label="Vehicle manufacturer" htmlFor="financial-manufacturer">
            <input className={inputClassName} id="financial-manufacturer" maxLength={120} onChange={(event) => changeHeader("manufacturer", event.target.value)} value={header.manufacturer} />
          </FieldSet>
          <FieldSet label="Vehicle model" htmlFor="financial-model">
            <input className={inputClassName} id="financial-model" maxLength={120} onChange={(event) => changeHeader("model", event.target.value)} value={header.model} />
          </FieldSet>
          <FieldSet label="Model year" htmlFor="financial-year">
            <input className={inputClassName} id="financial-year" max="2200" min="1900" onChange={(event) => changeHeader("modelYear", event.target.value)} type="number" value={header.modelYear} />
          </FieldSet>
          <FieldSet label="Vehicle registration" htmlFor="financial-registration">
            <input className={inputClassName} id="financial-registration" maxLength={80} onChange={(event) => changeHeader("vehicleRegistration", event.target.value)} value={header.vehicleRegistration} />
          </FieldSet>
          <FieldSet label="Job-card reference" htmlFor="financial-job-card">
            <input className={inputClassName} id="financial-job-card" maxLength={160} onChange={(event) => changeHeader("jobCardReference", event.target.value)} value={header.jobCardReference} />
          </FieldSet>
          <FieldSet label="Customer reference (optional)" htmlFor="financial-customer-ref">
            <input className={inputClassName} id="financial-customer-ref" maxLength={160} onChange={(event) => changeHeader("customerReference", event.target.value)} value={header.customerReference} />
          </FieldSet>
          <FieldSet label="Service description" htmlFor="financial-service-description" className="sm:col-span-2">
            <textarea className={`${inputClassName} min-h-20 resize-y`} id="financial-service-description" maxLength={4000} onChange={(event) => changeHeader("serviceDescription", event.target.value)} value={header.serviceDescription} />
          </FieldSet>
        </div>
      </section> : null}

      <section className="rounded-2xl border border-neutral-border bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-charcoal">Line items</h3>
            <p className="mt-1 text-xs leading-5 text-neutral-muted">Amounts are entered in INR. Keep each line tied to its source where available.</p>
          </div>
          <Button onClick={addLine}>Add line</Button>
        </div>
        <div className="mt-4 space-y-4">
          {lines.map((line, index) => <article className="rounded-xl border border-neutral-border p-3 sm:p-4" key={line.localId}>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <FieldSet label="Category" htmlFor={`line-${index}-category`}>
                <select className={inputClassName} id={`line-${index}-category`} onChange={(event) => changeLine(index, "category", event.target.value)} value={line.category}>
                  <option value="">Choose category</option>
                  {categories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </FieldSet>
              <FieldSet label="Description" htmlFor={`line-${index}-description`}>
                <input className={inputClassName} id={`line-${index}-description`} maxLength={500} onChange={(event) => changeLine(index, "description", event.target.value)} required value={line.description} />
              </FieldSet>
              <FieldSet label="Quantity" htmlFor={`line-${index}-quantity`}>
                <input className={inputClassName} id={`line-${index}-quantity`} min="0.001" onChange={(event) => changeLine(index, "quantity", event.target.value)} required step="0.001" type="number" value={line.quantity} />
              </FieldSet>
              <FieldSet label="Unit amount (₹)" htmlFor={`line-${index}-amount`}>
                <input className={inputClassName} id={`line-${index}-amount`} min="0" onChange={(event) => changeLine(index, "unitAmount", event.target.value)} required step="0.01" type="number" value={line.unitAmount} />
              </FieldSet>
              <FieldSet label="Line discount (₹)" htmlFor={`line-${index}-discount`}>
                <input className={inputClassName} id={`line-${index}-discount`} min="0" onChange={(event) => changeLine(index, "lineDiscountAmount", event.target.value)} required step="0.01" type="number" value={line.lineDiscountAmount} />
              </FieldSet>
              {isAdmin ? <FieldSet label="Discount type" htmlFor={`line-${index}-discount-kind`}>
                <select className={inputClassName} id={`line-${index}-discount-kind`} onChange={(event) => changeLine(index, "discountKind", event.target.value)} value={line.discountKind}>
                  <option value="none">None</option>
                  <option value="customer">Customer discount</option>
                  <option value="supplier">Supplier discount</option>
                </select>
              </FieldSet> : null}
              {isAdmin && isPurchase ? <FieldSet label="Historical purchase unit cost (₹)" htmlFor={`line-${index}-purchase-cost`} hint="Use the source value; leave blank when it is not confirmed.">
                <input className={inputClassName} id={`line-${index}-purchase-cost`} min="0" onChange={(event) => changeLine(index, "purchaseUnitCost", event.target.value)} step="0.0001" type="number" value={line.purchaseUnitCost} />
              </FieldSet> : null}
              {isAdmin && isExpense ? <FieldSet label="Expense category as recorded" htmlFor={`line-${index}-expense-category`}>
                <input className={inputClassName} id={`line-${index}-expense-category`} maxLength={120} onChange={(event) => changeLine(index, "accountingCategory", event.target.value)} value={line.accountingCategory} />
              </FieldSet> : null}
              {parts.length && !isExpense ? <FieldSet label="Existing catalogue part (optional)" htmlFor={`line-${index}-part`}>
                <select className={inputClassName} id={`line-${index}-part`} onChange={(event) => {
                  const part = parts.find((entry) => entry.part_id === event.target.value);
                  changeLine(index, "partId", event.target.value);
                  if (part) {
                    changeLine(index, "partNumber", part.part_number);
                    if (!line.description) changeLine(index, "description", part.name);
                  }
                }} value={line.partId}>
                  <option value="">Not linked</option>
                  {parts.map((part) => <option key={part.part_id} value={part.part_id}>{part.part_number} · {part.name}</option>)}
                </select>
              </FieldSet> : null}
              <FieldSet label="Part number (optional)" htmlFor={`line-${index}-part-number`}>
                <input className={inputClassName} id={`line-${index}-part-number`} maxLength={80} onChange={(event) => changeLine(index, "partNumber", event.target.value)} value={line.partNumber} />
              </FieldSet>
            </div>
            {line.sourceLocator && Object.keys(line.sourceLocator).length ? <p className="mt-2 text-[11px] text-neutral-muted">Source: {JSON.stringify(line.sourceLocator)}{line.confidence != null ? ` · confidence ${Math.round(Number(line.confidence) * 100)}%` : ""}</p> : null}
            <div className="mt-4 border-t border-neutral-border pt-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-charcoal">Line GST components</p>
                <Button className="min-h-8 px-3 py-1.5 text-xs" onClick={() => addTax(index)}>Add component</Button>
              </div>
              {line.taxes.map((tax) => <div className="mt-3 grid gap-2 sm:grid-cols-[8rem_1fr_1fr_auto]" key={tax.localId}>
                <select aria-label="GST component" className={inputClassName} onChange={(event) => changeTax("component", event.target.value, index, tax.localId)} value={tax.component}>
                  {taxComponents.map((component) => <option key={component}>{component}</option>)}
                </select>
                <input aria-label="GST rate percent" className={inputClassName} min="0" onChange={(event) => changeTax("ratePercent", event.target.value, index, tax.localId)} placeholder="Rate %" step="0.0001" type="number" value={tax.ratePercent} />
                <input aria-label="GST amount" className={inputClassName} min="0" onChange={(event) => changeTax("taxAmount", event.target.value, index, tax.localId)} placeholder="Tax amount ₹" step="0.01" type="number" value={tax.taxAmount} />
                <Button onClick={() => removeTax(tax.localId, index)} variant="quiet">Remove</Button>
                {tax.sourceLocator && Object.keys(tax.sourceLocator).length ? <p className="text-[11px] text-neutral-muted sm:col-span-4">Source: {JSON.stringify(tax.sourceLocator)}</p> : null}
              </div>)}
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-neutral-border pt-3">
              <p className="text-xs text-neutral-muted">Taxable line amount: <strong className="text-charcoal">{money(computed.rows[index]?.net)}</strong></p>
              <Button className="min-h-8 px-3 py-1.5 text-xs" disabled={lines.length === 1} onClick={() => removeLine(index)} variant="quiet">Remove line</Button>
            </div>
          </article>)}
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-[1fr_0.8fr]">
        <div className="rounded-2xl border border-neutral-border bg-white p-4 sm:p-5">
          <h3 className="text-sm font-semibold text-charcoal">GST and invoice discount</h3>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <FieldSet label="GST treatment from source" htmlFor="financial-tax-treatment">
              <select className={inputClassName} id="financial-tax-treatment" onChange={(event) => changeHeader("taxTreatment", event.target.value)} value={header.taxTreatment}>
                {gstTreatments.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </FieldSet>
            <FieldSet label="Invoice-level discount (₹)" htmlFor="financial-invoice-discount">
              <input className={inputClassName} id="financial-invoice-discount" min="0" onChange={(event) => changeHeader("invoiceDiscountTotal", event.target.value)} required step="0.01" type="number" value={header.invoiceDiscountTotal} />
            </FieldSet>
          </div>
          <div className="mt-4 border-t border-neutral-border pt-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-charcoal">Invoice GST components</p>
              <Button className="min-h-8 px-3 py-1.5 text-xs" onClick={() => addTax()}>Add component</Button>
            </div>
            {revisionTaxes.map((tax) => <div className="mt-3 grid gap-2 sm:grid-cols-[8rem_1fr_1fr_auto]" key={tax.localId}>
              <select aria-label="Invoice GST component" className={inputClassName} onChange={(event) => changeTax("component", event.target.value, null, tax.localId)} value={tax.component}>
                {taxComponents.map((component) => <option key={component}>{component}</option>)}
              </select>
              <input aria-label="Invoice GST rate percent" className={inputClassName} min="0" onChange={(event) => changeTax("ratePercent", event.target.value, null, tax.localId)} placeholder="Rate %" step="0.0001" type="number" value={tax.ratePercent} />
              <input aria-label="Invoice GST amount" className={inputClassName} min="0" onChange={(event) => changeTax("taxAmount", event.target.value, null, tax.localId)} placeholder="Tax amount ₹" step="0.01" type="number" value={tax.taxAmount} />
              <Button onClick={() => removeTax(tax.localId)} variant="quiet">Remove</Button>
              {tax.sourceLocator && Object.keys(tax.sourceLocator).length ? <p className="text-[11px] text-neutral-muted sm:col-span-4">Source: {JSON.stringify(tax.sourceLocator)}</p> : null}
            </div>)}
            {header.taxTreatment === "taxable" && revisionTaxes.length === 0 && lines.every((line) => line.taxes.length === 0)
              ? <p className="mt-2 text-xs text-amber-800">Add the tax components and rates shown on the source document.</p> : null}
          </div>
        </div>
        <div className="rounded-2xl border border-neutral-border bg-neutral-canvas p-4 sm:p-5">
          <h3 className="text-sm font-semibold text-charcoal">Calculated record total</h3>
          <dl className="mt-4 space-y-2.5 text-sm">
            <div className="flex justify-between gap-4"><dt className="text-neutral-muted">Line subtotal</dt><dd className="font-medium tabular-nums">{money(computed.subtotal)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-neutral-muted">Line discounts</dt><dd className="font-medium tabular-nums">− {money(computed.lineDiscounts)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-neutral-muted">Invoice discount</dt><dd className="font-medium tabular-nums">− {money(computed.invoiceDiscount)}</dd></div>
            <div className="flex justify-between gap-4 border-t border-neutral-border pt-2"><dt className="text-neutral-muted">Taxable amount</dt><dd className="font-medium tabular-nums">{money(computed.taxable)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-neutral-muted">GST</dt><dd className="font-medium tabular-nums">{money(computed.tax)}</dd></div>
            <div className="flex justify-between gap-4 border-t border-neutral-border pt-3 text-base"><dt className="font-semibold text-charcoal">Invoice total</dt><dd className="font-semibold tabular-nums text-charcoal">{money(computed.total)}</dd></div>
          </dl>
          {initial?.documentTotal != null || initial?.safe_payload?.header?.document_total != null ? <p className="mt-3 rounded-lg bg-white px-3 py-2 text-xs text-neutral-muted">
            Extracted document total: <strong className="text-charcoal">{money(initial.documentTotal ?? initial.safe_payload.header.document_total)}</strong>
          </p> : null}
          <p className="mt-3 text-xs leading-5 text-neutral-muted">Revenue reports use the taxable amount and exclude output GST. Cash received is tracked separately.</p>
        </div>
      </section>

      <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
        {onCancel ? <Button disabled={busy} onClick={onCancel}>Cancel</Button> : null}
        <Button disabled={busy} onClick={saveDraft}>{busy ? "Saving…" : "Save draft"}</Button>
        <Button disabled={busy} type="submit" variant="primary">{busy ? "Submitting…" : isAdmin && initial?.status === "submitted" ? "Submit correction" : "Submit verified record"}</Button>
      </div>
    </form>
  );
}

export { safePayloadToRecord };

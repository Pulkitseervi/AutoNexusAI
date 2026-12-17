import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button, EmptyState, Field, Notice, Spinner, inputClassName, formatDate } from "../components/ui.jsx";
import FinancialEntryForm from "../components/FinancialEntryForm.jsx";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { apiRequest } from "../lib/api.js";
import { uploadFinancialDocument } from "../lib/financialDocuments.js";

const kindLabels = {
  service_sale: "Service sale",
  parts_sale: "Parts sale",
  supplier_purchase: "Supplier purchase",
  operating_expense: "Operating expense",
  sales_return: "Sales return",
  sales_credit_note: "Sales credit note",
  purchase_return: "Purchase return",
  purchase_credit_note: "Purchase credit note",
};
const statusLabels = {
  uploaded: "Uploaded",
  processing: "Processing",
  review_required: "Review needed",
  submitted: "Submitted",
  could_not_process: "Manual entry needed",
  admin_action_required: "Admin review required",
};
const categoryLabels = {
  parts: "Spare parts",
  engine_oil: "Engine oil",
  accessories: "Accessories",
  labour: "Labour",
  other: "Other charges",
};
function amount(value) {
  if (value == null || !Number.isFinite(Number(value))) return "Incomplete";
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(value));
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dateMinus(days) {
  const d = new Date(`${today()}T00:00:00`);
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function currencyShort(value) {
  return new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(Number(value) || 0);
}

function shortDate(value) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(`${value}T00:00:00Z`));
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return <div className="rounded-xl border border-neutral-border bg-white px-3 py-2 shadow-lg">
    <p className="text-xs text-neutral-muted">{label}</p>
    <p className="mt-1 text-sm font-semibold text-charcoal">{amount(payload[0].value)}</p>
  </div>;
}

function Card({ label, value, detail, incomplete = false }) {
  return <article className="min-h-32 rounded-2xl border border-neutral-border bg-white p-5 shadow-sm shadow-charcoal/[0.025]">
    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-neutral-muted">{label}</p>
    <p className={`mt-4 text-2xl font-semibold tracking-tight ${incomplete ? "text-amber-800" : "text-charcoal"}`}>{value}</p>
    {detail ? <p className="mt-2 text-xs leading-5 text-neutral-muted">{detail}</p> : null}
  </article>;
}

function Panel({ title, detail, children }) {
  return <section className="min-w-0 rounded-2xl border border-neutral-border bg-white shadow-sm shadow-charcoal/[0.025]">
    <div className="border-b border-neutral-border px-5 py-4 sm:px-6">
      <h2 className="text-sm font-semibold text-charcoal">{title}</h2>
      {detail ? <p className="mt-1 text-xs leading-5 text-neutral-muted">{detail}</p> : null}
    </div>
    {children}
  </section>;
}

function Tabs({ items, value, onChange }) {
  return <div aria-label="Financial workspace sections" className="flex gap-2 overflow-x-auto border-b border-neutral-border pb-3" role="tablist">
    {items.map(([key, label]) => <button
      aria-selected={value === key}
      className={`shrink-0 rounded-xl px-3.5 py-2 text-sm font-semibold transition ${value === key ? "bg-brand-red text-white" : "bg-white text-neutral-muted hover:bg-neutral-canvas hover:text-charcoal"}`}
      key={key}
      onClick={() => onChange(key)}
      role="tab"
      type="button"
    >{label}</button>)}
  </div>;
}

function safeStatus(status) {
  return statusLabels[status] ?? "Processing";
}

function UploadPanel({ onUploaded }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  async function submitUpload(event) {
    event.preventDefault();
    const form = event.currentTarget;
    setError("");
    setSuccess("");
    if (!file) return setError("Choose a PDF or Excel document first.");
    setBusy(true);
    try {
      await uploadFinancialDocument(file);
      setFile(null);
      form.reset();
      setSuccess("Upload received. Processing status will appear in your history.");
      onUploaded?.();
    } catch (uploadError) {
      setError(uploadError.message || "Could not upload this document.");
    } finally {
      setBusy(false);
    }
  }

  return <Panel detail="PDF, XLSX and XLS files up to 50 MB. Uploaded files are stored privately." title="Upload a business document">
    <form className="space-y-4 p-5 sm:p-6" onSubmit={submitUpload}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {success ? <Notice tone="success">{success}</Notice> : null}
      <Field hint="Use job cards, sales invoices, daily workshop reports, supplier invoices, expense bills, credit notes or returns." htmlFor="financial-upload" label="Select file" required>
        <input
          accept=".pdf,.xlsx,.xls,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
          className={`${inputClassName} file:mr-3 file:rounded-lg file:border-0 file:bg-neutral-canvas file:px-3 file:py-1.5 file:text-xs file:font-semibold`}
          id="financial-upload"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          type="file"
        />
      </Field>
      {file ? <p className="text-xs text-neutral-muted">Selected: {file.name} · {(file.size / (1024 * 1024)).toFixed(1)} MB</p> : null}
      <Button disabled={busy} type="submit" variant="primary">{busy ? <Spinner label="Uploading" /> : "Upload privately"}</Button>
      <p className="text-xs leading-5 text-neutral-muted">Supplier invoices and other restricted records remain hidden from staff. If scanning is unavailable, enter permitted sales details manually.</p>
    </form>
  </Panel>;
}

function ReceiptList({ items, loading, onRefresh }) {
  return <Panel detail="Only safe receipt status is shown here. Supplier invoice names, contents and amounts remain private." title="Your upload history">
    <div className="flex justify-end px-5 pt-3"><Button className="min-h-8 px-3 py-1 text-xs" disabled={loading} onClick={onRefresh}>Refresh</Button></div>
    {loading ? <div className="p-6"><Spinner label="Loading uploads" /></div>
      : items.length ? <ul className="divide-y divide-neutral-border px-5">
        {items.map((item) => <li className="flex flex-wrap items-center justify-between gap-3 py-4" key={item.receipt_id}>
          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.safe_status === "submitted" ? "bg-emerald-50 text-emerald-800" : item.safe_status === "could_not_process" ? "bg-amber-50 text-amber-900" : "bg-neutral-canvas text-neutral-muted"}`}>
            {safeStatus(item.safe_status)}
          </span>
          <span className="text-xs text-neutral-muted">Updated {formatDate(item.updated_at)}</span>
        </li>)}
      </ul>
      : <div className="p-5"><EmptyState description="Uploads you submit will appear with a safe processing status." title="No uploads yet" /></div>}
  </Panel>;
}

function ReviewQueue({ items, loading, onSelect, onRefresh }) {
  return <Panel detail="Only revenue-related fields approved for staff review appear here. Raw text and supplier/expense extraction remain Admin-only." title="Extraction review queue">
    <div className="flex justify-end px-5 pt-3"><Button className="min-h-8 px-3 py-1 text-xs" disabled={loading} onClick={onRefresh}>Refresh</Button></div>
    {loading ? <div className="p-6"><Spinner label="Loading extraction reviews" /></div>
      : items.length ? <div className="divide-y divide-neutral-border px-5">
        {items.map((item) => {
          const payload = item.safe_payload ?? {};
          const confidence = Number(payload.classification_confidence);
          return <article className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center" key={item.review_draft_id}>
            <div>
              <p className="text-sm font-semibold text-charcoal">{(payload.documentType ?? "Revenue document").replaceAll("_", " ")}</p>
              <p className="mt-1 text-xs text-neutral-muted">{payload.lines?.length ?? 0} extracted line(s) · {safeStatus(item.draft_status === "submitted" ? "submitted" : "review_required")}</p>
              {Number.isFinite(confidence) ? <p className="mt-1 text-xs text-neutral-muted">Classification confidence: {Math.round(confidence * 100)}%</p> : null}
              {item.missing_fields?.length ? <p className="mt-1 text-xs text-amber-800">Missing: {item.missing_fields.join(", ")}</p> : null}
            </div>
            {item.draft_status !== "submitted" ? <Button onClick={() => onSelect(item)} variant="primary">Review and correct</Button> : <span className="text-xs font-semibold text-emerald-700">Submitted</span>}
          </article>;
        })}
      </div> : <div className="p-5"><EmptyState description="When a permitted revenue document is processed, its structured fields will be listed here." title="Nothing to review" /></div>}
  </Panel>;
}

function TransactionTable({ items, onSelect, admin = false }) {
  if (!items.length) return <div className="p-5"><EmptyState description="Submitted financial records will appear here." title="No records yet" /></div>;
  return <div className="overflow-x-auto">
    <table className="w-full min-w-[660px] border-collapse text-left text-sm">
      <thead><tr className="border-b border-neutral-border text-[10px] uppercase tracking-wider text-neutral-muted">
        <th className="px-5 py-3 font-semibold">Date</th><th className="px-5 py-3 font-semibold">Type</th><th className="px-5 py-3 font-semibold">Reference</th><th className="px-5 py-3 font-semibold">Status</th><th className="px-5 py-3 text-right font-semibold">Taxable</th><th className="px-5 py-3" />
      </tr></thead>
      <tbody>{items.map((item) => <tr className="border-b border-neutral-border/70 last:border-0" key={item.transaction_id}>
        <td className="whitespace-nowrap px-5 py-3.5 text-xs text-neutral-muted">{item.current_revision?.business_date ?? "—"}</td>
        <td className="whitespace-nowrap px-5 py-3.5 text-xs font-medium text-charcoal">{kindLabels[item.transaction_kind] ?? item.transaction_kind}</td>
        <td className="max-w-48 truncate px-5 py-3.5 text-xs text-neutral-muted">{item.current_revision?.invoice_reference ?? item.external_reference ?? "—"}</td>
        <td className="px-5 py-3.5"><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${item.status === "submitted" ? "bg-emerald-50 text-emerald-800" : item.status === "voided" ? "bg-neutral-canvas text-neutral-muted" : "bg-amber-50 text-amber-900"}`}>{item.status}</span></td>
        <td className="whitespace-nowrap px-5 py-3.5 text-right text-xs font-semibold tabular-nums text-charcoal">{item.current_revision ? amount(item.current_revision.taxable_total) : "—"}</td>
        <td className="px-5 py-3.5 text-right"><Button className="min-h-8 px-3 py-1 text-xs" onClick={() => onSelect(item)}>{admin ? "Open" : "View"}</Button></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function DetailPanel({ detail, payments, audit, isAdmin, onClose, onCorrect, onVoid, onPayment, onSupplierPayment, onReversePayment, onDownload }) {
  const revision = detail.current_revision;
  return <div className="fixed inset-0 z-40 flex items-end justify-center bg-charcoal/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-5">
    <section aria-modal="true" className="max-h-[94vh] w-full max-w-5xl overflow-y-auto rounded-t-3xl border border-neutral-border bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-7" role="dialog">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-border pb-4">
        <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-red">{kindLabels[detail.transaction_kind]}</p><h2 className="mt-1 text-xl font-semibold text-charcoal">{revision?.invoice_reference ?? detail.external_reference ?? "Financial record"}</h2><p className="mt-1 text-xs text-neutral-muted">{revision?.business_date} · {detail.status}</p></div>
        <div className="flex flex-wrap gap-2">
          {isAdmin && detail.status === "submitted" ? <Button onClick={() => onCorrect(detail)}>Create correction</Button> : null}
          {isAdmin && ["supplier_purchase", "operating_expense"].includes(detail.transaction_kind) && detail.status === "submitted" ? <Button onClick={() => onSupplierPayment(detail)}>Record supplier payment</Button> : null}
          {isAdmin && detail.status === "submitted" ? <Button onClick={() => onVoid(detail)} variant="danger">Void record</Button> : null}
          {!isAdmin && detail.status === "submitted" ? <Button onClick={() => onPayment(detail)}>Record payment</Button> : null}
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
      {!revision ? <div className="py-6"><Notice>This record has no saved revision yet.</Notice></div> : <>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Card label="Taxable amount" value={amount(revision.taxable_total)} />
          <Card label="GST" value={amount(Number(revision.cgst_total) + Number(revision.sgst_total) + Number(revision.utgst_total) + Number(revision.igst_total))} />
          <Card label="Invoice total" value={amount(revision.grand_total)} />
          {isAdmin ? <Card label="Cost completeness" value={revision.cost_completeness ?? "Not assessed"} /> : null}
        </div>
        <div className="mt-5 overflow-x-auto rounded-xl border border-neutral-border">
          <table className="w-full min-w-[700px] text-left text-xs">
            <thead><tr className="border-b border-neutral-border bg-neutral-canvas text-neutral-muted"><th className="px-3 py-2.5">Category</th><th className="px-3 py-2.5">Description</th><th className="px-3 py-2.5 text-right">Qty</th><th className="px-3 py-2.5 text-right">Unit amount</th><th className="px-3 py-2.5 text-right">Discount</th><th className="px-3 py-2.5 text-right">Taxable</th>{isAdmin ? <th className="px-3 py-2.5 text-right">Purchase unit cost</th> : null}</tr></thead>
            <tbody>{revision.lines?.map((line) => <tr className="border-b border-neutral-border/70 last:border-0" key={line.line_id}>
              <td className="px-3 py-3">{categoryLabels[line.line_category] ?? line.line_category}</td><td className="px-3 py-3">{line.description}</td><td className="px-3 py-3 text-right tabular-nums">{line.quantity}</td><td className="px-3 py-3 text-right tabular-nums">{amount(line.unit_amount)}</td><td className="px-3 py-3 text-right tabular-nums">{amount(line.line_discount_amount)}</td><td className="px-3 py-3 text-right tabular-nums">{amount(line.taxable_amount)}</td>{isAdmin ? <td className="px-3 py-3 text-right tabular-nums">{line.purchase_unit_cost == null ? "—" : amount(line.purchase_unit_cost)}</td> : null}
            </tr>)}</tbody>
          </table>
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Panel title="Record details"><dl className="grid gap-2 p-4 text-xs sm:grid-cols-2">
            {[["Vehicle manufacturer", revision.manufacturer_text], ["Vehicle model", revision.model_text], ["Registration", revision.vehicle_registration_text], ["Job card", revision.job_card_reference], ["Customer reference", revision.customer_reference_text], ["Service description", revision.service_description], ["Input GST eligibility", isAdmin ? revision.input_gst_eligibility : null], ["Supplier", isAdmin ? revision.supplier_name_snapshot : null]].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt className="text-neutral-muted">{label}</dt><dd className="mt-0.5 font-medium text-charcoal">{value}</dd></div>)}
          </dl></Panel>
          <Panel title="Payments" detail="Collections are separate from revenue.">
            {payments.length ? <ul className="divide-y divide-neutral-border px-4">{payments.map((payment) => <li className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs" key={payment.payment_id}><span>{payment.payment_method} · {payment.payment_kind} · {formatDate(payment.paid_at)}</span><span className="ml-auto flex items-center gap-3"><strong className="tabular-nums">{amount(payment.amount)}</strong>{isAdmin && ["receipt", "supplier_payment"].includes(payment.payment_kind) ? <Button className="min-h-7 px-2 py-1 text-[10px]" onClick={() => onReversePayment(payment)}>Refund / reverse</Button> : null}</span></li>)}</ul> : <p className="p-4 text-xs text-neutral-muted">No payments recorded.</p>}
          </Panel>
        </div>
        {isAdmin ? <>
          <div className="mt-4 rounded-xl border border-neutral-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-charcoal">Source documents</h3>
              {detail.documents?.map((doc) => <Button className="min-h-8 px-3 py-1 text-xs" key={doc.document_id} onClick={() => onDownload(doc.document_id)}>Open source</Button>)}
            </div>
            {!detail.documents?.length ? <p className="mt-2 text-xs text-neutral-muted">No linked source document.</p> : null}
          </div>
          <div className="mt-4 rounded-xl border border-neutral-border p-4">
            <h3 className="text-sm font-semibold text-charcoal">Audit history</h3>
            {audit.length ? <ol className="mt-3 space-y-2">{audit.map((event) => <li className="flex flex-wrap justify-between gap-2 border-t border-neutral-border pt-2 text-xs" key={event.audit_event_id}><span><strong>{event.event_type.replaceAll("_", " ")}</strong>{event.reason ? ` · ${event.reason}` : ""}</span><span className="text-neutral-muted">{formatDate(event.occurred_at)}</span></li>)}</ol> : <p className="mt-2 text-xs text-neutral-muted">No audit events are available.</p>}
          </div>
        </> : null}
      </>}
    </section>
  </div>;
}

function PaymentForm({ transaction, paymentKind = "receipt", onClose, onSaved }) {
  const [amountValue, setAmountValue] = useState("");
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const endpoint = paymentKind === "supplier_payment" ? "/api/financial/admin" : "/api/financial";
      await apiRequest(`${endpoint}/transactions/${transaction.transaction_id}/payments`, {
        method: "POST",
        body: { amount: Number(amountValue), method, kind: paymentKind, paidAt: new Date().toISOString(), reference, idempotencyKey: crypto.randomUUID() },
      });
      onSaved?.();
      onClose();
    } catch (saveError) {
      setError(saveError.message || "Could not record the payment.");
    } finally {
      setBusy(false);
    }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-charcoal/45 p-4">
    <form className="w-full max-w-md space-y-4 rounded-2xl border border-neutral-border bg-white p-5 shadow-2xl" onSubmit={submit}>
      <div><h2 className="text-lg font-semibold text-charcoal">{paymentKind === "supplier_payment" ? "Record supplier payment" : "Record payment received"}</h2><p className="mt-1 text-xs text-neutral-muted">This updates payment balances, not revenue or expense totals.</p></div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field htmlFor="payment-amount" label={`Amount (${paymentKind === "supplier_payment" ? "paid" : "received"} ₹)`} required><input className={inputClassName} id="payment-amount" min="0.01" onChange={(event) => setAmountValue(event.target.value)} required step="0.01" type="number" value={amountValue} /></Field>
      <Field htmlFor="payment-method" label="Payment method" required><select className={inputClassName} id="payment-method" onChange={(event) => setMethod(event.target.value)} value={method}><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="other">Other</option></select></Field>
      <Field htmlFor="payment-reference" label="Payment reference (optional)"><input className={inputClassName} id="payment-reference" maxLength={160} onChange={(event) => setReference(event.target.value)} value={reference} /></Field>
      <div className="flex justify-end gap-2"><Button disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy} type="submit" variant="primary">{busy ? "Saving…" : "Record payment"}</Button></div>
    </form>
  </div>;
}

function PaymentReversalForm({ transaction, payment, payments, onClose, onSaved }) {
  const [amountValue, setAmountValue] = useState("");
  const [method, setMethod] = useState(payment.payment_method);
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reversed = payments.filter((item) => item.reverses_payment_id === payment.payment_id)
    .reduce((sum, item) => sum + Number(item.amount), 0);
  const remaining = Math.max(0, Number(payment.amount) - reversed);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/financial/admin/transactions/${transaction.transaction_id}/payments/reverse`, {
        method: "POST",
        body: { paymentId: payment.payment_id, amount: Number(amountValue), kind: "refund", method, paidAt: new Date().toISOString(), reference, idempotencyKey: crypto.randomUUID() },
      });
      await onSaved?.();
      onClose();
    } catch (saveError) {
      setError(saveError.message || "Could not record the refund or reversal.");
    } finally {
      setBusy(false);
    }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-charcoal/45 p-4">
    <form className="w-full max-w-md space-y-4 rounded-2xl border border-neutral-border bg-white p-5 shadow-2xl" onSubmit={submit}>
      <div><h2 className="text-lg font-semibold text-charcoal">Record payment refund</h2><p className="mt-1 text-xs text-neutral-muted">Remaining refundable amount: {amount(remaining)}.</p></div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field htmlFor="refund-amount" label="Amount refunded (₹)" required><input className={inputClassName} id="refund-amount" max={remaining} min="0.01" onChange={(event) => setAmountValue(event.target.value)} required step="0.01" type="number" value={amountValue} /></Field>
      <Field htmlFor="refund-method" label="Payment method" required><select className={inputClassName} id="refund-method" onChange={(event) => setMethod(event.target.value)} value={method}><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="other">Other</option></select></Field>
      <Field htmlFor="refund-reference" label="Reference (optional)"><input className={inputClassName} id="refund-reference" maxLength={160} onChange={(event) => setReference(event.target.value)} value={reference} /></Field>
      <div className="flex justify-end gap-2"><Button disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || remaining <= 0} type="submit" variant="primary">{busy ? "Saving…" : "Record refund"}</Button></div>
    </form>
  </div>;
}

function StaffFinancials() {
  const [searchParams] = useSearchParams();
  const serviceEntryRequested = searchParams.get("entry") === "service";
  const [tab, setTab] = useState(serviceEntryRequested ? "manual" : "upload");
  const [receipts, setReceipts] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [parts, setParts] = useState([]);
  const [review, setReview] = useState(null);
  const [detail, setDetail] = useState(null);
  const [payments, setPayments] = useState([]);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (serviceEntryRequested) setTab("manual");
  }, [serviceEntryRequested]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [uploadData, reviewData, transactionData] = await Promise.all([
        apiRequest("/api/financial/uploads/mine"),
        apiRequest("/api/financial/reviews/mine"),
        apiRequest("/api/financial/transactions"),
      ]);
      setReceipts(uploadData.items ?? []);
      setReviews(reviewData.items ?? []);
      setTransactions(transactionData.items ?? []);
    } catch (loadError) {
      setError(loadError.message || "Could not load financial records.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    apiRequest("/api/inventory/parts").then((result) => setParts(result.items ?? [])).catch(() => setParts([]));
  }, [refresh]);

  async function openDetail(row) {
    setError("");
    try {
      const loaded = await apiRequest(`/api/financial/transactions/${row.transaction_id}`);
      setDetail(loaded);
      const paymentData = await apiRequest(`/api/financial/transactions/${row.transaction_id}/payments`);
      setPayments(paymentData.items ?? []);
    } catch (loadError) {
      setError(loadError.message || "Could not open this record.");
    }
  }

  function startReview(item) {
    setReview(item);
    setTab("review");
  }

  const tabs = [["upload", "Upload"], ["manual", "Manual entry"], ["review", `AI review${reviews.length ? ` (${reviews.filter((item) => item.draft_status !== "submitted").length})` : ""}`], ["history", "My history"]];
  return <div className="space-y-6">
    <section><p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">Staff workspace</p><h1 className="mt-2 text-3xl font-semibold tracking-tight text-charcoal">Revenue records</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">Upload a business record, review permitted extracted values, or enter a service and sale manually.</p></section>
    {error ? <Notice tone="error">{error}</Notice> : null}
    <Tabs items={tabs} onChange={(next) => { setTab(next); if (next !== "review") setReview(null); }} value={tab} />
    {tab === "upload" ? <div className="grid gap-5 xl:grid-cols-2"><UploadPanel onUploaded={refresh} /><ReceiptList items={receipts} loading={loading} onRefresh={refresh} /></div> : null}
    {tab === "manual" ? <Panel title="Manual revenue entry" detail="Manual entries and AI-reviewed records use the same financial transaction model."><div className="p-5 sm:p-6"><FinancialEntryForm isAdmin={false} onSubmitted={refresh} parts={parts} /></div></Panel> : null}
    {tab === "review" ? review ? <Panel detail="Check every extracted field, correct uncertain values and submit when verified." title="Review extracted information">
      <div className="p-5 sm:p-6"><FinancialEntryForm initial={review} isAdmin={false} onCancel={() => setReview(null)} onSubmitted={() => { setReview(null); refresh(); }} parts={parts} /></div>
    </Panel> : <ReviewQueue items={reviews.filter((item) => item.draft_status !== "submitted")} loading={loading} onRefresh={refresh} onSelect={startReview} /> : null}
    {tab === "history" ? <Panel detail="Your own service and parts-sale drafts and submissions." title="My revenue history"><div className="flex justify-end px-5 pt-3"><Button className="min-h-8 px-3 py-1 text-xs" disabled={loading} onClick={refresh}>Refresh</Button></div><TransactionTable items={transactions} onSelect={openDetail} /></Panel> : null}
    {detail ? <DetailPanel detail={detail} isAdmin={false} onClose={() => setDetail(null)} onPayment={() => setPaymentOpen(true)} payments={payments} /> : null}
    {detail && paymentOpen ? <PaymentForm onClose={() => setPaymentOpen(false)} onSaved={() => openDetail(detail)} transaction={detail} /> : null}
  </div>;
}

function groupRevenue(rows, granularity) {
  const grouped = new Map();
  for (const row of rows ?? []) {
    const date = new Date(`${row.date}T00:00:00Z`);
    let key = row.date;
    if (granularity === "week") {
      const day = date.getUTCDay() || 7;
      date.setUTCDate(date.getUTCDate() - day + 1);
      key = date.toISOString().slice(0, 10);
    } else if (granularity === "month") key = row.date.slice(0, 7);
    else if (granularity === "year") key = row.date.slice(0, 4);
    grouped.set(key, (grouped.get(key) ?? 0) + Number(row.revenue || 0));
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, revenue]) => ({ date, revenue }));
}

function AdminFinancials() {
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState("overview");
  const [from, setFrom] = useState(dateMinus(29));
  const [to, setTo] = useState(today());
  const [report, setReport] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [exceptions, setExceptions] = useState([]);
  const [granularity, setGranularity] = useState("day");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState(null);
  const [payments, setPayments] = useState([]);
  const [audit, setAudit] = useState([]);
  const [reversalPayment, setReversalPayment] = useState(null);
  const [supplierPaymentOpen, setSupplierPaymentOpen] = useState(false);
  const [formRecord, setFormRecord] = useState(null);
  const [createRecordOpen, setCreateRecordOpen] = useState(searchParams.get("entry") === "service");
  const [voidTarget, setVoidTarget] = useState(null);
  const [voidReason, setVoidReason] = useState("");
  const [docExtractions, setDocExtractions] = useState(null);
  const [selectedDoc, setSelectedDoc] = useState(null);
  const [actionError, setActionError] = useState("");

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [reportData, transactionData, documentData, exceptionData] = await Promise.all([
        apiRequest(`/api/financial/admin/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
        apiRequest("/api/financial/admin/transactions"),
        apiRequest("/api/financial/admin/documents"),
        apiRequest("/api/financial/admin/exceptions"),
      ]);
      setReport(reportData);
      setTransactions(transactionData.items ?? []);
      setDocuments(documentData.items ?? []);
      setExceptions(exceptionData.items ?? []);
    } catch (loadError) {
      setError(loadError.message || "Could not load financial reporting.");
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => { loadReport(); }, [loadReport]);

  async function openDetail(row) {
    setError("");
    setActionError("");
    try {
      const [record, paymentData, auditData] = await Promise.all([
        apiRequest(`/api/financial/transactions/${row.transaction_id}`),
        apiRequest(`/api/financial/transactions/${row.transaction_id}/payments`),
        apiRequest(`/api/financial/admin/transactions/${row.transaction_id}/audit`),
      ]);
      setDetail(record);
      setPayments(paymentData.items ?? []);
      setAudit(auditData.items ?? []);
    } catch (loadError) {
      setError(loadError.message || "Could not open this financial record.");
    }
  }

  async function downloadDocument(documentId) {
    try {
      const result = await apiRequest(`/api/financial/admin/documents/${documentId}/download`);
      window.open(result.url, "_blank", "noopener,noreferrer");
    } catch (loadError) {
      setActionError(loadError.message || "Could not open the source document.");
    }
  }

  async function openExtraction(document) {
    setSelectedDoc(document);
    try {
      const result = await apiRequest(`/api/financial/admin/documents/${document.document_id}/extractions`);
      setDocExtractions(result.items ?? []);
    } catch (loadError) {
      setActionError(loadError.message || "Could not load the extraction results.");
    }
  }

  async function confirmVoid() {
    if (!voidTarget || !voidReason.trim()) return;
    setBusy(true);
    setActionError("");
    try {
      await apiRequest(`/api/financial/admin/transactions/${voidTarget.transaction_id}/void`, { method: "POST", body: { reason: voidReason } });
      setVoidTarget(null);
      setVoidReason("");
      setDetail(null);
      await loadReport();
    } catch (voidError) {
      setActionError(voidError.message || "Could not void this transaction.");
    } finally {
      setBusy(false);
    }
  }

  const chartRows = useMemo(() => groupRevenue(report?.dailyRevenue, granularity), [report, granularity]);
  const categoryRows = Object.entries(report?.revenueByCategory ?? {}).map(([key, value]) => ({ category: categoryLabels[key] ?? key, amount: Number(value) }));
  const tabs = [["overview", "Overview"], ["records", `Records (${transactions.length})`], ["documents", `Documents (${documents.length})`], ["exceptions", `Exceptions (${exceptions.length})`]];
  const metrics = report ? [
    ["Revenue (ex GST)", amount(report.revenue), "Validated service and parts sales"],
    ["Supplier purchases", amount(report.purchaseGross), `${amount(report.purchaseNet)} before GST; not an operating expense`],
    ["Known COGS", amount(report.cogs), report.profitComplete ? "FIFO cost allocated to sold or consumed stock" : "Some historical costs are incomplete"],
    ["Gross profit", report.grossProfit == null ? "Incomplete" : amount(report.grossProfit), "Revenue less COGS", report.grossProfit == null],
    ["Operating expenses", amount(report.operatingExpenses), "Recorded separately from inventory purchases"],
    ["Operational net profit", report.operationalNetProfit == null ? "Incomplete" : amount(report.operationalNetProfit), "Management measure; not statutory accounting profit", report.operationalNetProfit == null],
    ["Payments received", amount(report.paymentsReceived), "Cash collections, separate from revenue"],
    ["Outstanding balances", amount(report.outstanding), "Submitted sales less recorded collections"],
    ["Purchases & expenses due", amount(report.supplierOutstanding), "Submitted supplier invoices and expenses less payments"],
    ["Inventory known value", amount(report.inventoryKnownValue), report.inventoryValueComplete ? "Historical cost layers" : "Partial value; missing or uncertain cost layers"],
  ] : [];

  return <div className="space-y-6">
    <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
      <div><p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">Admin financial intelligence</p><h1 className="mt-2 text-3xl font-semibold tracking-tight text-charcoal">Financials</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">Validated workshop exports and manual records, with source documents, costs and audit history.</p></div>
      <div className="grid gap-2 sm:grid-cols-[auto_auto_auto_auto] sm:items-end">
        <Field htmlFor="report-from" label="From"><input className={inputClassName} id="report-from" onChange={(event) => setFrom(event.target.value)} type="date" value={from} /></Field>
        <Field htmlFor="report-to" label="To"><input className={inputClassName} id="report-to" onChange={(event) => setTo(event.target.value)} type="date" value={to} /></Field>
        <Button disabled={loading} onClick={loadReport}>{loading ? "Refreshing…" : "Refresh"}</Button>
        <Button onClick={() => setCreateRecordOpen(true)} variant="primary">New financial record</Button>
      </div>
    </section>
    {error ? <Notice tone="error">{error}</Notice> : null}
    {actionError ? <Notice tone="error">{actionError}</Notice> : null}
    <Tabs items={tabs} onChange={setTab} value={tab} />

    {tab === "overview" ? report ? <>
      {!report.profitComplete ? <Notice tone="warning">Profit is incomplete because some part costs, supplier credit allocations or input GST treatment need verification. Known COGS is shown separately. No incomplete profit figure is presented as confirmed.</Notice> : null}
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{metrics.map(([label, value, detail, incomplete]) => <Card detail={detail} incomplete={incomplete} key={label} label={label} value={value} />)}</section>
      <section className="grid gap-5 xl:grid-cols-[1.35fr_0.9fr]">
        <Panel detail="Revenue is grouped by the selected interval." title="Revenue trend">
          <div className="flex justify-end px-5 pt-3"><select aria-label="Revenue chart interval" className={`${inputClassName} min-h-9 w-36 py-1.5 text-xs`} onChange={(event) => setGranularity(event.target.value)} value={granularity}><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Yearly</option></select></div>
          {chartRows.length ? <div className="h-[280px] px-3 pb-3 pt-5"><ResponsiveContainer height="100%" width="100%"><AreaChart data={chartRows} margin={{ top: 6, right: 12, bottom: 0, left: 0 }}><defs><linearGradient id="financialRevenueFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#C62828" stopOpacity={0.2} /><stop offset="100%" stopColor="#C62828" stopOpacity={0.015} /></linearGradient></defs><CartesianGrid stroke="#e9ebee" strokeDasharray="3 3" vertical={false} /><XAxis axisLine={false} dataKey="date" tick={{ fill: "#667085", fontSize: 10 }} tickFormatter={granularity === "day" ? shortDate : (value) => value} tickLine={false} minTickGap={20} /><YAxis axisLine={false} tick={{ fill: "#667085", fontSize: 10 }} tickFormatter={(value) => `₹${currencyShort(value)}`} tickLine={false} width={54} /><Tooltip content={<ChartTooltip />} /><Area dataKey="revenue" fill="url(#financialRevenueFill)" stroke="#C62828" strokeWidth={2.5} type="monotone" /></AreaChart></ResponsiveContainer></div> : <div className="p-5"><EmptyState description="Revenue will appear after financial records are submitted." title="No revenue in this period" /></div>}
        </Panel>
        <Panel detail="Taxable sales amount, excluding output GST." title="Revenue categories">
          {categoryRows.length ? <div className="h-[280px] px-2 pb-3 pt-6"><ResponsiveContainer height="100%" width="100%"><BarChart data={categoryRows} layout="vertical" margin={{ top: 0, right: 18, bottom: 0, left: 4 }}><CartesianGrid stroke="#e9ebee" strokeDasharray="3 3" horizontal={false} /><XAxis axisLine={false} tick={{ fill: "#667085", fontSize: 10 }} tickFormatter={(value) => `₹${currencyShort(value)}`} tickLine={false} type="number" /><YAxis axisLine={false} dataKey="category" tick={{ fill: "#667085", fontSize: 10 }} tickLine={false} type="category" width={94} /><Tooltip content={<ChartTooltip />} /><Bar dataKey="amount" fill="#C62828" radius={[0, 6, 6, 0]} /></BarChart></ResponsiveContainer></div> : <div className="p-5"><EmptyState description="Category analysis will appear once sales are submitted." title="No category totals" /></div>}
        </Panel>
      </section>
      <Panel detail={`Documents uploaded: ${documents.length} · Processing exceptions: ${exceptions.length} · Financial records: ${transactions.length}`} title="Document and staff activity">
        <div className="grid gap-3 p-5 sm:grid-cols-3"><Card label="Uploaded documents" value={documents.length.toLocaleString("en-IN")} detail="Includes restricted uploads; contents remain Admin-only" /><Card label="Submitted records" value={transactions.filter((row) => row.status === "submitted").length.toLocaleString("en-IN")} detail="No approval queue" /><Card label="Needs Admin review" value={exceptions.length.toLocaleString("en-IN")} detail="Restricted or ambiguous processing cases" incomplete={exceptions.length > 0} /></div>
      </Panel>
    </> : <div className="p-5"><Spinner label="Loading financial reports" /></div> : null}

    {tab === "records" ? <Panel detail="Open a record to inspect source data, payments and audit history." title="Financial transaction records">
      <TransactionTable admin items={transactions} onSelect={openDetail} />
    </Panel> : null}

    {tab === "documents" ? <Panel detail="Private documents, raw extraction attempts and signed source links. Only Admin can access these details." title="Uploaded documents">
      {documents.length ? <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead><tr className="border-b border-neutral-border bg-neutral-canvas text-[10px] uppercase tracking-wider text-neutral-muted"><th className="px-5 py-3">File</th><th className="px-5 py-3">Classification</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Uploaded</th><th className="px-5 py-3">Size</th><th className="px-5 py-3" /></tr></thead><tbody>{documents.map((doc) => <tr className="border-b border-neutral-border/70 last:border-0" key={doc.document_id}><td className="max-w-72 truncate px-5 py-3.5 font-medium text-charcoal">{doc.original_filename}</td><td className="px-5 py-3.5">{doc.document_classification.replaceAll("_", " ")}</td><td className="px-5 py-3.5">{doc.processing_status.replaceAll("_", " ")}</td><td className="whitespace-nowrap px-5 py-3.5 text-neutral-muted">{formatDate(doc.created_at)}</td><td className="px-5 py-3.5">{(doc.byte_size / 1024 / 1024).toFixed(1)} MB</td><td className="px-5 py-3.5 text-right"><div className="flex justify-end gap-2"><Button className="min-h-8 px-3 py-1 text-xs" onClick={() => downloadDocument(doc.document_id)}>Open file</Button><Button className="min-h-8 px-3 py-1 text-xs" onClick={() => openExtraction(doc)}>Extraction</Button></div></td></tr>)}</tbody></table></div> : <div className="p-5"><EmptyState description="Uploaded source documents will appear here." title="No documents yet" /></div>}
    </Panel> : null}

    {tab === "exceptions" ? <Panel detail="Ambiguous, restricted or failed processing cases. Supplier invoice amounts and contents remain visible only to Admin." title="Document exceptions">
      {exceptions.length ? <div className="divide-y divide-neutral-border px-5">{exceptions.map((item) => <article className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center" key={item.job_id}><div><p className="text-sm font-semibold text-charcoal">{item.document?.original_filename ?? "Private document"}</p><p className="mt-1 text-xs text-neutral-muted">{item.status} · {item.attempt_count}/{item.max_attempts} attempts · {item.last_error_code ?? "Needs review"}</p><p className="mt-1 text-xs text-neutral-muted">{item.document?.document_classification?.replaceAll("_", " ") ?? "Unclassified"} · {formatDate(item.created_at)}</p></div><div className="flex gap-2"><Button onClick={() => item.document && downloadDocument(item.document.document_id)}>Open source</Button><Button onClick={() => item.document && openExtraction(item.document)}>Extraction details</Button></div></article>)}</div> : <div className="p-5"><EmptyState description="Unresolved processing cases will appear here." title="No exceptions" /></div>}
    </Panel> : null}

    {detail ? <DetailPanel detail={detail} audit={audit} isAdmin onClose={() => setDetail(null)} onCorrect={(record) => { setFormRecord(record); setDetail(null); }} onDownload={downloadDocument} onPayment={() => {}} onReversePayment={setReversalPayment} onSupplierPayment={() => setSupplierPaymentOpen(true)} onVoid={setVoidTarget} payments={payments} /> : null}
    {detail && reversalPayment ? <PaymentReversalForm onClose={() => setReversalPayment(null)} onSaved={async () => { await openDetail(detail); await loadReport(); }} payment={reversalPayment} payments={payments} transaction={detail} /> : null}
    {detail && supplierPaymentOpen ? <PaymentForm onClose={() => setSupplierPaymentOpen(false)} onSaved={async () => { await openDetail(detail); await loadReport(); }} paymentKind="supplier_payment" transaction={detail} /> : null}
    {formRecord ? <div className="fixed inset-0 z-50 overflow-y-auto bg-charcoal/45 p-3 sm:p-6"><div className="mx-auto my-4 max-w-5xl rounded-3xl border border-neutral-border bg-white p-5 sm:p-7"><div className="mb-5 flex justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[0.15em] text-brand-red">New immutable revision</p><h2 className="mt-1 text-xl font-semibold text-charcoal">Correct financial record</h2></div><Button onClick={() => setFormRecord(null)}>Close</Button></div><FinancialEntryForm initial={{ ...formRecord, revisionId: null }} isAdmin onCancel={() => setFormRecord(null)} onSubmitted={() => { setFormRecord(null); loadReport(); }} /></div></div> : null}
    {createRecordOpen ? <div className="fixed inset-0 z-50 overflow-y-auto bg-charcoal/45 p-3 sm:p-6"><div className="mx-auto my-4 max-w-5xl rounded-3xl border border-neutral-border bg-white p-5 sm:p-7"><div className="mb-5 flex justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[0.15em] text-brand-red">Financial entry</p><h2 className="mt-1 text-xl font-semibold text-charcoal">Create a financial record</h2></div><Button onClick={() => setCreateRecordOpen(false)}>Close</Button></div><FinancialEntryForm isAdmin onCancel={() => setCreateRecordOpen(false)} onSubmitted={() => { setCreateRecordOpen(false); loadReport(); }} /></div></div> : null}
    {voidTarget ? <div className="fixed inset-0 z-50 grid place-items-center bg-charcoal/45 p-4"><section className="w-full max-w-lg space-y-4 rounded-2xl border border-neutral-border bg-white p-5 shadow-2xl"><div><h2 className="text-lg font-semibold text-charcoal">Void financial record</h2><p className="mt-1 text-xs leading-5 text-neutral-muted">Voiding preserves the record and audit history. Inventory changes are reversed only when the costing history can be safely restored.</p></div>{actionError ? <Notice tone="error">{actionError}</Notice> : null}<Field htmlFor="void-reason" label="Reason" required><textarea className={`${inputClassName} min-h-24 resize-y`} id="void-reason" onChange={(event) => setVoidReason(event.target.value)} value={voidReason} /></Field><div className="flex justify-end gap-2"><Button disabled={busy} onClick={() => setVoidTarget(null)}>Cancel</Button><Button disabled={busy || !voidReason.trim()} onClick={confirmVoid} variant="danger">{busy ? "Voiding…" : "Void record"}</Button></div></section></div> : null}
    {selectedDoc ? <div className="fixed inset-0 z-50 grid place-items-center bg-charcoal/50 p-4" onClick={(event) => { if (event.target === event.currentTarget) { setSelectedDoc(null); setDocExtractions(null); } }}><section className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-neutral-border bg-white p-5 shadow-2xl"><div className="flex justify-between gap-3"><div><h2 className="text-lg font-semibold text-charcoal">Extraction history</h2><p className="mt-1 text-xs text-neutral-muted">{selectedDoc.original_filename}</p></div><Button onClick={() => { setSelectedDoc(null); setDocExtractions(null); }}>Close</Button></div>{docExtractions ? <pre className="mt-4 overflow-x-auto rounded-xl bg-neutral-canvas p-4 text-[11px] leading-5 text-charcoal">{JSON.stringify(docExtractions, null, 2)}</pre> : <div className="py-8"><Spinner label="Loading extraction attempts" /></div>}</section></div> : null}
  </div>;
}

export default function FinancialPage() {
  const { permissions, profile } = useAuth();
  const isAdmin = profile?.role?.key === "admin" || permissions.includes("financial.reports.admin");
  return isAdmin ? <AdminFinancials /> : <StaffFinancials />;
}

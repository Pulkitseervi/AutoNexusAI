import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import FinancialEntryForm from "../../components/FinancialEntryForm.jsx";
import { Button, EmptyState, Field, Notice, Spinner, inputClassName, formatDate } from "../../components/ui.jsx";
import { apiRequest } from "../../lib/api.js";
import { uploadFinancialDocument } from "../../lib/financialDocuments.js";

const statusLabels = {
  uploaded: "Uploaded",
  processing: "Processing",
  review_required: "Review needed",
  submitted: "Submitted",
  could_not_process: "Manual entry needed",
  admin_action_required: "Admin action required",
};

function UploadPanel({ onUploaded, serviceContext }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  async function submitUpload(event) {
    event.preventDefault();
    const form = event.currentTarget;
    setError("");
    setSuccess("");
    if (!file) {
      setError("Choose a PDF or Excel document first.");
      return;
    }
    setBusy(true);
    try {
      const intake = await uploadFinancialDocument(file);
      setFile(null);
      form.reset();
      setSuccess(intake.alreadyExists
        ? "This file was already uploaded. Its existing processing result was retained."
        : "Upload received securely and queued for processing.");
      await onUploaded?.();
    } catch (uploadError) {
      setError(uploadError.message || "Could not upload this document.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="rounded-2xl border border-neutral-border bg-white">
    <div className="border-b border-neutral-border px-5 py-4">
      <h2 className="text-sm font-semibold text-charcoal">{serviceContext ? "Scan a service document" : "Upload a business document"}</h2>
      <p className="mt-1 text-xs leading-5 text-neutral-muted">PDF, XLSX or XLS up to 50 MB. Scanned PDFs are OCR processed; workbook sheets and source locations are retained.</p>
    </div>
    <form className="space-y-4 p-5" onSubmit={submitUpload}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {success ? <Notice tone="success">{success}</Notice> : null}
      <Field
        hint={serviceContext
          ? "Upload an individual job card or a relevant daily workshop Excel report. The processor determines document type from its content."
          : "Supports individual job cards, daily workshop reports, sales documents, supplier invoices, expenses and credit notes."}
        htmlFor="scanner-upload"
        label="Select document"
        required
      >
        <input
          accept=".pdf,.xlsx,.xls,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
          className={`${inputClassName} file:mr-3 file:rounded-lg file:border-0 file:bg-neutral-canvas file:px-3 file:py-1.5 file:text-xs file:font-semibold`}
          id="scanner-upload"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          type="file"
        />
      </Field>
      {file ? <p className="text-xs text-neutral-muted">Selected: {file.name} · {(file.size / (1024 * 1024)).toFixed(1)} MB</p> : null}
      <Button disabled={busy} type="submit" variant="primary">{busy ? <Spinner label="Uploading" /> : "Upload securely"}</Button>
      <p className="text-xs leading-5 text-neutral-muted">Supplier and expense content is restricted to Admin. Staff can only review permitted revenue extraction.</p>
    </form>
  </section>;
}

function UploadHistory({ items, loading, onRefresh, onRetry, retryingDocumentId, canRetry }) {
  return <section className="rounded-2xl border border-neutral-border bg-white">
    <div className="flex items-center justify-between gap-3 border-b border-neutral-border px-5 py-4">
      <div>
        <h2 className="text-sm font-semibold text-charcoal">Upload history</h2>
        <p className="mt-1 text-xs text-neutral-muted">Only safe processing status is shown.</p>
      </div>
      <Button className="min-h-8 px-3 py-1 text-xs" disabled={loading} onClick={onRefresh}>Refresh</Button>
    </div>
    {loading ? <div className="p-5"><Spinner label="Loading uploads" /></div>
      : items.length ? <ul className="divide-y divide-neutral-border px-5">
        {items.map((item) => <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={item.receipt_id}>
          <div>
            <span className="text-xs font-semibold text-charcoal">{statusLabels[item.safe_status] ?? "Processing"}</span>
            <span className="ml-3 text-xs text-neutral-muted">Updated {formatDate(item.updated_at)}</span>
          </div>
          {["could_not_process", "admin_action_required"].includes(item.safe_status)
            ? <Button
                className="min-h-8 px-3 py-1 text-xs"
                disabled={!canRetry || retryingDocumentId === item.document_id}
                onClick={() => onRetry(item.document_id)}
              >
                {retryingDocumentId === item.document_id ? <Spinner label="Retrying" /> : "Retry processing"}
              </Button>
            : null}
        </li>)}
      </ul> : <div className="p-5"><EmptyState description="Your uploads and processing status will appear here." title="No documents uploaded" /></div>}
  </section>;
}

function ReviewQueue({ items, loading, onSelect, onRefresh }) {
  const pending = items.filter((item) => item.draft_status !== "submitted" && item.draft_status !== "discarded");
  return <section className="rounded-2xl border border-neutral-border bg-white">
    <div className="flex items-center justify-between gap-3 border-b border-neutral-border px-5 py-4">
      <div>
        <h2 className="text-sm font-semibold text-charcoal">Revenue extraction review</h2>
        <p className="mt-1 text-xs text-neutral-muted">Check uncertain values and source totals before submitting.</p>
      </div>
      <Button className="min-h-8 px-3 py-1 text-xs" disabled={loading} onClick={onRefresh}>Refresh</Button>
    </div>
    {loading ? <div className="p-5"><Spinner label="Loading extraction reviews" /></div>
      : pending.length ? <div className="divide-y divide-neutral-border px-5">
        {pending.map((item) => {
          const payload = item.safe_payload ?? {};
          const confidence = Number(payload.classification_confidence);
          return <article className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center" key={item.review_draft_id}>
            <div>
              <p className="text-sm font-semibold capitalize text-charcoal">{(payload.documentType ?? "Revenue document").replaceAll("_", " ")}</p>
              <p className="mt-1 text-xs text-neutral-muted">{payload.lines?.length ?? 0} line(s) · {formatDate(item.created_at)}</p>
              {Number.isFinite(confidence) ? <p className="mt-1 text-xs text-neutral-muted">Classification confidence: {Math.round(confidence * 100)}%</p> : null}
              {item.missing_fields?.length ? <p className="mt-1 text-xs text-amber-800">Missing source fields: {item.missing_fields.join(", ")}</p> : null}
            </div>
            <Button onClick={() => onSelect(item)} variant="primary">Review and correct</Button>
          </article>;
        })}
      </div> : <div className="p-5"><EmptyState description="Revenue documents awaiting staff verification will appear here. Restricted documents are not shown." title="Nothing to review" /></div>}
  </section>;
}

export default function DocumentScannerWorkspace({ serviceContext = false }) {
  const [receipts, setReceipts] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [workerStatus, setWorkerStatus] = useState(null);
  const [selectedReview, setSelectedReview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [workerStatusUnavailable, setWorkerStatusUnavailable] = useState(false);
  const [retryingDocumentId, setRetryingDocumentId] = useState(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [uploadResult, reviewResult, statusResult] = await Promise.allSettled([
        apiRequest("/api/financial/uploads/mine"),
        apiRequest("/api/financial/reviews/mine"),
        apiRequest("/api/financial/processing/status"),
      ]);
      if (uploadResult.status === "rejected") throw uploadResult.reason;
      if (reviewResult.status === "rejected") throw reviewResult.reason;
      const uploadData = uploadResult.value;
      const reviewData = reviewResult.value;
      setReceipts(uploadData.items ?? []);
      setReviews(reviewData.items ?? []);
      setWorkerStatusUnavailable(statusResult.status === "rejected");
      setWorkerStatus(statusResult.status === "fulfilled" ? statusResult.value : null);
      if (statusResult.status === "rejected") {
        setError("Worker status is unavailable. Apply the latest financial worker-status migration and refresh.");
      }
    } catch (loadError) {
      setError(loadError.message || "Could not load document processing status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function retryProcessing(documentId) {
    setError("");
    setRetryingDocumentId(documentId);
    try {
      await apiRequest(`/api/financial/uploads/${documentId}/retry`, { method: "POST", body: {} });
      await refresh();
    } catch (retryError) {
      setError(retryError.message || "Could not retry document processing.");
    } finally {
      setRetryingDocumentId(null);
    }
  }

  return <div className="space-y-6">
    {error ? <Notice tone="error">{error}</Notice> : null}
    {workerStatusUnavailable
      ? <Notice tone="warning">Worker status cannot be verified. Apply the current Supabase migrations, then refresh; a missing worker heartbeat or AI configuration will be shown separately.</Notice>
      : !workerStatus || workerStatus.activeWorkers === 0
      ? <Notice tone="warning">No document worker heartbeat is detected. Configure the worker-only Supabase service-role credential in `.env.worker`, then start it with `npm run worker:documents`. Manual entry remains available.</Notice>
      : workerStatus.configuredWorkers === 0
        ? <Notice tone="warning">The document worker is online, but no AI provider is configured. Set `AI_BASE_URL`, `AI_MODEL`, and optionally `AI_API_KEY` in `.env.worker`; until then uploads will fall back to manual entry and no values will be fabricated.</Notice>
        : <Notice tone="info">Document worker online; AI extraction is configured. Uploaded data still requires staff verification before a revenue transaction is submitted.</Notice>}
    {selectedReview ? <section className="rounded-2xl border border-neutral-border bg-white p-5">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-sm font-semibold text-charcoal">Verify extracted information</h2><p className="mt-1 text-xs text-neutral-muted">Only permitted revenue details are available for staff review.</p></div>
        <Button onClick={() => setSelectedReview(null)}>Back to queue</Button>
      </div>
      <FinancialEntryForm
        initial={selectedReview}
        isAdmin={false}
        onSubmitted={async () => { setSelectedReview(null); await refresh(); }}
      />
    </section> : <>
      <div className="grid gap-5 xl:grid-cols-2">
        <UploadPanel onUploaded={refresh} serviceContext={serviceContext} />
        <UploadHistory
          canRetry={Boolean(workerStatus?.configuredWorkers)}
          items={receipts}
          loading={loading}
          onRefresh={refresh}
          onRetry={retryProcessing}
          retryingDocumentId={retryingDocumentId}
        />
      </div>
      <ReviewQueue items={reviews} loading={loading} onRefresh={refresh} onSelect={setSelectedReview} />
    </>}
    <section className="flex flex-col justify-between gap-3 rounded-2xl border border-neutral-border bg-white p-5 sm:flex-row sm:items-center">
      <div><h2 className="text-sm font-semibold text-charcoal">Need to enter a record manually?</h2><p className="mt-1 text-xs text-neutral-muted">Manual and document-reviewed revenue records use the same validated financial submission workflow.</p></div>
      <Link className="inline-flex min-h-10 items-center justify-center rounded-xl bg-brand-red px-4 py-2 text-sm font-semibold text-white" to="/financials?entry=service">Open manual financial entry</Link>
    </section>
  </div>;
}

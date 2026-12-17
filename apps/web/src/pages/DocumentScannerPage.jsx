import { Link, useLocation } from "react-router";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import DocumentScannerWorkspace from "../features/financial/DocumentScannerWorkspace.jsx";
import { Notice } from "../components/ui.jsx";

export default function DocumentScannerPage() {
  const { permissions } = useAuth();
  const location = useLocation();
  if (!permissions.includes("financial.upload.create")) {
    return <Notice tone="error">Your account is not permitted to upload financial documents.</Notice>;
  }

  return <div className="space-y-6">
    <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
      <div>
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">PDF and Excel processing</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-charcoal">Document Scanner</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">Upload a job card, daily workshop report, sales document, supplier invoice or expense document for private extraction and verification.</p>
      </div>
      <Link className="inline-flex min-h-10 items-center justify-center rounded-xl border border-neutral-border bg-white px-4 py-2 text-sm font-semibold text-charcoal" to="/services">Back to Services</Link>
    </section>
    <DocumentScannerWorkspace serviceContext={new URLSearchParams(location.search).get("source") === "services"} />
  </div>;
}

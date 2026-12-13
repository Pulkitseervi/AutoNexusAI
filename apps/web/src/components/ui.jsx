import { useEffect } from "react";

const buttonStyles = {
  primary: "bg-brand-red text-white shadow-sm shadow-brand-red/15 hover:bg-brand-red/90",
  secondary: "border border-neutral-border bg-white text-charcoal hover:border-brand-red/40 hover:text-brand-red",
  dark: "bg-charcoal text-white hover:bg-charcoal/90",
  quiet: "text-neutral-muted hover:bg-neutral-canvas hover:text-charcoal",
  danger: "border border-red-200 bg-red-50 text-red-700 hover:bg-red-100",
};

export function Button({
  children,
  variant = "secondary",
  className = "",
  disabled = false,
  type = "button",
  ...props
}) {
  return (
    <button
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-red disabled:cursor-not-allowed disabled:opacity-55 ${buttonStyles[variant]} ${className}`}
      disabled={disabled}
      type={type}
      {...props}
    >
      {children}
    </button>
  );
}

export function IconButton({ label, children, className = "", ...props }) {
  return (
    <button
      aria-label={label}
      className={`inline-flex h-9 w-9 items-center justify-center rounded-lg text-neutral-muted transition hover:bg-neutral-canvas hover:text-charcoal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-red ${className}`}
      type="button"
      {...props}
    >
      {children}
    </button>
  );
}

export function Modal({ title, description, onClose, children, size = "max-w-xl" }) {
  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-charcoal/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-5"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        aria-labelledby="modal-title"
        aria-modal="true"
        className={`max-h-[94vh] w-full overflow-y-auto rounded-t-3xl border border-neutral-border bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-7 ${size}`}
        role="dialog"
      >
        <div className="mb-6 flex items-start justify-between gap-5">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-charcoal" id="modal-title">{title}</h2>
            {description ? <p className="mt-1.5 text-sm leading-6 text-neutral-muted">{description}</p> : null}
          </div>
          <IconButton label="Close dialog" onClick={onClose}>
            <span aria-hidden="true" className="text-xl leading-none">×</span>
          </IconButton>
        </div>
        {children}
      </section>
    </div>
  );
}

export function Notice({ tone = "info", children, className = "" }) {
  const tones = {
    info: "border-blue-200 bg-blue-50 text-blue-900",
    success: "border-emerald-200 bg-emerald-50 text-emerald-900",
    error: "border-red-200 bg-red-50 text-red-900",
    warning: "border-amber-200 bg-amber-50 text-amber-950",
  };
  return (
    <div className={`rounded-xl border px-4 py-3 text-sm leading-6 ${tones[tone]} ${className}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function StatusBadge({ status }) {
  const styles = {
    draft: "bg-amber-50 text-amber-800 ring-amber-200",
    confirmed: "bg-emerald-50 text-emerald-800 ring-emerald-200",
    cancelled: "bg-neutral-canvas text-neutral-muted ring-neutral-border",
  };
  const label = status ? status[0].toUpperCase() + status.slice(1) : "Unknown";
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${styles[status] ?? styles.cancelled}`}>{label}</span>;
}

export function Spinner({ label = "Loading" }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-neutral-muted">
      <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-neutral-border border-t-brand-red" />
      {label}
    </span>
  );
}

export function LoadingState({ label = "Loading records" }) {
  return (
    <div className="flex min-h-48 items-center justify-center rounded-2xl border border-neutral-border bg-white">
      <Spinner label={label} />
    </div>
  );
}

export function EmptyState({ title, description, action }) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center rounded-2xl border border-dashed border-neutral-border bg-white px-6 py-10 text-center">
      <span aria-hidden="true" className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-neutral-canvas text-lg font-semibold text-neutral-muted">AN</span>
      <h3 className="text-base font-semibold text-charcoal">{title}</h3>
      <p className="mt-2 max-w-md text-sm leading-6 text-neutral-muted">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export const inputClassName = "min-h-11 w-full rounded-xl border border-neutral-border bg-white px-3.5 py-2.5 text-sm text-charcoal outline-none transition placeholder:text-neutral-muted/70 focus:border-brand-red focus:ring-4 focus:ring-brand-red/10 disabled:bg-neutral-canvas disabled:text-neutral-muted";

export function Field({ label, htmlFor, hint, required = false, children, className = "" }) {
  return (
    <div className={className}>
      <label className="mb-1.5 block text-sm font-medium text-charcoal" htmlFor={htmlFor}>
        {label}{required ? <span className="ml-1 text-brand-red">*</span> : null}
      </label>
      {children}
      {hint ? <p className="mt-1.5 text-xs leading-5 text-neutral-muted">{hint}</p> : null}
    </div>
  );
}

export function formatAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
}

export function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

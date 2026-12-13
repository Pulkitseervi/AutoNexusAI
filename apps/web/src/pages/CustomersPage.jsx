import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { CustomerFormModal } from "../components/customer-vehicle.jsx";
import { Button, EmptyState, formatDate, inputClassName, LoadingState, Notice, Spinner } from "../components/ui.jsx";
import { apiRequest } from "../lib/api.js";

const pageSize = 50;

export default function CustomersPage() {
  const { permissions } = useAuth();
  const canManage = permissions.includes("customers.manage");
  const [customers, setCustomers] = useState([]);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editor, setEditor] = useState(null);
  const requestId = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadCustomers = useCallback(async (append = false) => {
    const currentRequest = ++requestId.current;
    setError("");
    if (append) setLoadingMore(true);
    else setLoading(true);
    const offset = append ? customers.length : 0;
    const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
    if (search) params.set("search", search);
    try {
      const result = await apiRequest(`/api/customers?${params.toString()}`);
      if (currentRequest !== requestId.current) return;
      setCustomers((current) => append
        ? [...new Map([...current, ...(result.items ?? [])].map((item) => [item.customer_id, item])).values()]
        : result.items ?? []);
      setHasMore(Boolean(result.hasMore));
    } catch (loadError) {
      if (currentRequest !== requestId.current) return;
      setError(loadError.message || "Could not load customers.");
      if (!append) setCustomers([]);
    } finally {
      if (currentRequest === requestId.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [customers.length, search]);

  useEffect(() => {
    setCustomers([]);
    loadCustomers(false);
  }, [search]);

  function handleSaved(customer) {
    setEditor(null);
    setSuccess(editor?.mode === "edit" ? "Customer details updated." : "Customer added.");
    if (search) setSearchInput("");
    else loadCustomers(false);
    if (editor?.mode === "edit") {
      setCustomers((current) => current.map((item) => item.customer_id === customer.customer_id ? { ...item, ...customer } : item));
    }
  }

  return (
    <div className="space-y-7">
      <section className="flex flex-col justify-between gap-5 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">Customer directory</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.035em] text-charcoal sm:text-4xl">Customers</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">Manage customer contact details, vehicles and linked service history.</p>
        </div>
        {canManage ? <Button onClick={() => setEditor({ mode: "create", customer: null })} variant="primary">Add customer</Button> : null}
      </section>

      {success ? <Notice className="flex items-center justify-between gap-3" tone="success"><span>{success}</span><button aria-label="Dismiss" className="font-semibold" onClick={() => setSuccess("")} type="button">×</button></Notice> : null}
      {error ? <Notice tone="error">{error} <button className="ml-2 font-semibold underline" onClick={() => loadCustomers(false)} type="button">Try again</button></Notice> : null}

      <section className="overflow-hidden rounded-2xl border border-neutral-border bg-white shadow-sm shadow-charcoal/[0.02]">
        <div className="flex flex-col gap-4 border-b border-neutral-border p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <h2 className="text-base font-semibold text-charcoal">Customer records</h2>
            <p className="mt-1 text-xs text-neutral-muted">Search by customer name or mobile number.</p>
          </div>
          <input aria-label="Search customers" className={`${inputClassName} sm:max-w-sm`} maxLength={120} onChange={(event) => setSearchInput(event.target.value)} placeholder="Name or mobile number" type="search" value={searchInput} />
        </div>
        {loading ? <div className="p-5"><LoadingState label="Loading customers" /></div>
          : customers.length ? <>
            <div className="divide-y divide-neutral-border">
              {customers.map((customer) => <article className="flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center sm:p-5" key={customer.customer_id}>
                <div className="min-w-0">
                  <Link className="text-base font-semibold text-charcoal hover:text-brand-red" to={`/customers/${customer.customer_id}`}>{customer.full_name}</Link>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-muted">
                    <span>{customer.mobile_number}</span>
                    {customer.email ? <span>{customer.email}</span> : null}
                    <span>Registered {formatDate(customer.created_at)}</span>
                  </div>
                  {customer.address ? <p className="mt-2 truncate text-xs text-neutral-muted">{customer.address}</p> : null}
                </div>
                <div className="flex shrink-0 gap-2">
                  <Link className="inline-flex min-h-10 items-center justify-center rounded-xl border border-neutral-border bg-white px-4 py-2.5 text-sm font-semibold text-charcoal transition hover:border-brand-red/40 hover:text-brand-red" to={`/customers/${customer.customer_id}`}>View profile</Link>
                  {canManage ? <Button onClick={() => setEditor({ mode: "edit", customer })}>Edit</Button> : null}
                </div>
              </article>)}
            </div>
            {hasMore ? <div className="flex justify-center border-t border-neutral-border p-4">
              <Button disabled={loadingMore} onClick={() => loadCustomers(true)}>{loadingMore ? <Spinner label="Loading more" /> : "Load more customers"}</Button>
            </div> : null}
          </> : <div className="p-5">
            <EmptyState
              action={canManage && !search ? <Button onClick={() => setEditor({ mode: "create", customer: null })} variant="primary">Add customer</Button> : null}
              description={search ? "Try another name or mobile number." : "Customer profiles will appear here when entered. No sample customer records are added."}
              title={search ? "No matching customers" : "No customer records yet"}
            />
          </div>}
      </section>

      {editor ? <CustomerFormModal customer={editor.customer} onClose={() => setEditor(null)} onSaved={handleSaved} /> : null}
    </div>
  );
}

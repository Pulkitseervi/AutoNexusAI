import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { VehicleFormModal } from "../components/customer-vehicle.jsx";
import { Button, EmptyState, formatDate, inputClassName, LoadingState, Notice, Spinner } from "../components/ui.jsx";
import { apiRequest } from "../lib/api.js";

const pageSize = 50;

export default function VehiclesPage() {
  const { permissions } = useAuth();
  const canManage = permissions.includes("vehicles.manage");
  const [vehicles, setVehicles] = useState([]);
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

  const loadVehicles = useCallback(async (append = false) => {
    const currentRequest = ++requestId.current;
    setError("");
    if (append) setLoadingMore(true);
    else setLoading(true);
    const offset = append ? vehicles.length : 0;
    const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
    if (search) params.set("search", search);
    try {
      const result = await apiRequest(`/api/vehicles?${params.toString()}`);
      if (currentRequest !== requestId.current) return;
      setVehicles((current) => append
        ? [...new Map([...current, ...(result.items ?? [])].map((item) => [item.vehicle_id, item])).values()]
        : result.items ?? []);
      setHasMore(Boolean(result.hasMore));
    } catch (loadError) {
      if (currentRequest !== requestId.current) return;
      setError(loadError.message || "Could not load vehicles.");
      if (!append) setVehicles([]);
    } finally {
      if (currentRequest === requestId.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [search, vehicles.length]);

  useEffect(() => {
    setVehicles([]);
    loadVehicles(false);
  }, [search]);

  function handleSaved(vehicle) {
    setEditor(null);
    setSuccess(editor?.mode === "edit" ? "Vehicle details updated." : "Vehicle registered.");
    if (editor?.mode === "edit") setVehicles((current) => current.map((item) => item.vehicle_id === vehicle.vehicle_id ? { ...item, ...vehicle } : item));
    else loadVehicles(false);
  }

  return (
    <div className="space-y-7">
      <section className="flex flex-col justify-between gap-5 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">Vehicle directory</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.035em] text-charcoal sm:text-4xl">Vehicles</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">Keep registration details, customer ownership and service history connected.</p>
        </div>
        {canManage ? <Button onClick={() => setEditor({ mode: "create", vehicle: null })} variant="primary">Register vehicle</Button> : null}
      </section>

      {success ? <Notice className="flex items-center justify-between gap-3" tone="success"><span>{success}</span><button aria-label="Dismiss" className="font-semibold" onClick={() => setSuccess("")} type="button">×</button></Notice> : null}
      {error ? <Notice tone="error">{error} <button className="ml-2 font-semibold underline" onClick={() => loadVehicles(false)} type="button">Try again</button></Notice> : null}

      <section className="overflow-hidden rounded-2xl border border-neutral-border bg-white shadow-sm shadow-charcoal/[0.02]">
        <div className="flex flex-col gap-4 border-b border-neutral-border p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div><h2 className="text-base font-semibold text-charcoal">Registered vehicles</h2><p className="mt-1 text-xs text-neutral-muted">Search registration, manufacturer or model.</p></div>
          <input aria-label="Search vehicles" className={`${inputClassName} sm:max-w-sm`} maxLength={120} onChange={(event) => setSearchInput(event.target.value)} placeholder="Registration, manufacturer or model" type="search" value={searchInput} />
        </div>
        {loading ? <div className="p-5"><LoadingState label="Loading vehicles" /></div>
          : vehicles.length ? <>
            <div className="grid gap-3 p-4 sm:grid-cols-2 sm:p-5 xl:grid-cols-3">
              {vehicles.map((vehicle) => <article className="flex min-h-52 flex-col rounded-2xl border border-neutral-border p-5 transition hover:border-brand-red/30 hover:shadow-md hover:shadow-charcoal/[0.03]" key={vehicle.vehicle_id}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono text-xs font-bold uppercase tracking-[0.14em] text-brand-red">{vehicle.registration_number}</p>
                    <h3 className="mt-2 truncate text-base font-semibold text-charcoal">{[vehicle.manufacturer, vehicle.model_name].filter(Boolean).join(" ")}</h3>
                    <p className="mt-1 text-xs text-neutral-muted">{vehicle.model_year || "Year not recorded"} · {vehicle.vehicle_category || "Category not recorded"}</p>
                    {vehicle.backfill_conflicts?.length ? <p className="mt-2 text-xs font-medium text-amber-800">Legacy details need verification</p> : null}
                  </div>
                  <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-neutral-canvas text-xs font-bold text-neutral-muted">VH</span>
                </div>
                <div className="mt-5 flex-1 border-t border-neutral-border pt-4">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-muted">Owner</p>
                  {vehicle.customers ? <Link className="mt-1 inline-block text-sm font-semibold text-charcoal hover:text-brand-red" to={`/customers/${vehicle.customer_id}`}>{vehicle.customers.full_name}</Link> : <p className="mt-1 text-sm text-neutral-muted">Customer unavailable</p>}
                  <p className="mt-0.5 text-xs text-neutral-muted">{vehicle.customers?.mobile_number || ""}</p>
                </div>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="text-[11px] text-neutral-muted">Registered {vehicle.registration_date ? formatDate(vehicle.registration_date) : "date not recorded"}</span>
                  <Link className="shrink-0 text-xs font-semibold text-brand-red hover:underline" to={`/vehicles/${vehicle.vehicle_id}`}>View vehicle →</Link>
                </div>
                {canManage ? <div className="mt-3 border-t border-neutral-border pt-3"><Button className="min-h-9 px-3 py-2 text-xs" onClick={() => setEditor({ mode: "edit", vehicle })}>Edit vehicle</Button></div> : null}
              </article>)}
            </div>
            {hasMore ? <div className="flex justify-center border-t border-neutral-border p-4"><Button disabled={loadingMore} onClick={() => loadVehicles(true)}>{loadingMore ? <Spinner label="Loading more" /> : "Load more vehicles"}</Button></div> : null}
          </> : <div className="p-5">
            <EmptyState
              action={canManage && !search ? <Button onClick={() => setEditor({ mode: "create", vehicle: null })} variant="primary">Register vehicle</Button> : null}
              description={search ? "Try a different registration, manufacturer or model." : "Registered vehicles will appear here. No models or catalogue data are prefilled."}
              title={search ? "No matching vehicles" : "No vehicles registered"}
            />
          </div>}
      </section>

      {editor ? <VehicleFormModal vehicle={editor.vehicle} onClose={() => setEditor(null)} onSaved={handleSaved} /> : null}
    </div>
  );
}

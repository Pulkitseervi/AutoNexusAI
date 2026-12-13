import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { CustomerFormModal, ServiceHistory, VehicleFormModal } from "../components/customer-vehicle.jsx";
import { Button, EmptyState, formatDate, LoadingState, Notice } from "../components/ui.jsx";
import { apiRequest } from "../lib/api.js";

export default function CustomerDetailsPage() {
  const { customerId } = useParams();
  const navigate = useNavigate();
  const { permissions } = useAuth();
  const canManageCustomers = permissions.includes("customers.manage");
  const canManageVehicles = permissions.includes("vehicles.manage");
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editor, setEditor] = useState(null);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setProfile(await apiRequest(`/api/customers/${customerId}`));
    } catch (loadError) {
      setError(loadError.message || "Could not load this customer profile.");
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => { loadProfile(); }, [loadProfile]);

  function handleCustomerSaved(customer) {
    setEditor(null);
    setProfile((current) => current ? { ...current, item: customer } : current);
    setSuccess("Customer details updated.");
    loadProfile();
  }

  function handleVehicleSaved(vehicle) {
    setEditor(null);
    setSuccess("Vehicle registered.");
    loadProfile();
    if (vehicle?.vehicle_id) navigate(`/vehicles/${vehicle.vehicle_id}`);
  }

  if (loading && !profile) return <LoadingState label="Loading customer profile" />;
  if (error && !profile) return <div className="space-y-4"><Link className="text-sm font-semibold text-brand-red" to="/customers">← Customers</Link><Notice tone="error">{error} <button className="ml-2 font-semibold underline" onClick={loadProfile} type="button">Try again</button></Notice></div>;
  if (!profile) return null;

  const { item: customer, vehicles = [], serviceHistory = [] } = profile;
  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-muted hover:text-brand-red" to="/customers"><span aria-hidden="true">←</span> Customers</Link>
        <div className="flex flex-wrap gap-2">
          {canManageVehicles ? <Button onClick={() => setEditor({ mode: "vehicle-create" })} variant="primary">Register vehicle</Button> : null}
          {canManageCustomers ? <Button onClick={() => setEditor({ mode: "customer-edit" })}>Edit customer</Button> : null}
        </div>
      </div>
      {success ? <Notice className="flex items-center justify-between gap-3" tone="success"><span>{success}</span><button aria-label="Dismiss" className="font-semibold" onClick={() => setSuccess("")} type="button">×</button></Notice> : null}
      {error ? <Notice tone="error">{error} <button className="ml-2 font-semibold underline" onClick={loadProfile} type="button">Refresh</button></Notice> : null}

      <section className="rounded-3xl border border-neutral-border bg-white p-5 shadow-sm shadow-charcoal/[0.025] sm:p-7">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <div className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-brand-red/8 text-lg font-bold text-brand-red">{customer.full_name.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")}</div>
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-red">Customer profile</p>
              <h1 className="mt-1.5 break-words text-3xl font-semibold tracking-tight text-charcoal">{customer.full_name}</h1>
              <p className="mt-2 text-sm text-neutral-muted">Customer ID <span className="font-mono text-xs">{customer.customer_id}</span></p>
            </div>
          </div>
          <div className="grid gap-3 rounded-2xl bg-neutral-canvas p-4 sm:min-w-64">
            <div><p className="text-[10px] font-bold uppercase tracking-wider text-neutral-muted">Registered</p><p className="mt-1 text-sm font-semibold text-charcoal">{formatDate(customer.created_at)}</p></div>
            <div><p className="text-[10px] font-bold uppercase tracking-wider text-neutral-muted">Mobile</p><p className="mt-1 text-sm font-semibold text-charcoal">{customer.mobile_number}</p></div>
          </div>
        </div>
        <div className="mt-6 grid gap-4 border-t border-neutral-border pt-5 sm:grid-cols-2">
          <div><p className="text-xs font-semibold text-neutral-muted">Email</p><p className="mt-1.5 break-words text-sm text-charcoal">{customer.email || "Not provided"}</p></div>
          <div><p className="text-xs font-semibold text-neutral-muted">Address</p><p className="mt-1.5 whitespace-pre-wrap text-sm text-charcoal">{customer.address || "Not provided"}</p></div>
          {customer.source_system ? <div className="sm:col-span-2"><p className="text-xs font-semibold text-neutral-muted">Imported identifier</p><p className="mt-1.5 text-sm text-charcoal">{customer.source_system} · <span className="font-mono text-xs">{customer.source_reference}</span></p></div> : null}
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-red">Customer garage</p><h2 className="mt-1 text-xl font-semibold text-charcoal">Vehicles <span className="text-neutral-muted">({vehicles.length})</span></h2></div>
          {canManageVehicles ? <Button onClick={() => setEditor({ mode: "vehicle-create" })}>Add a vehicle</Button> : null}
        </div>
        {vehicles.length ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {vehicles.map((vehicle) => <article className="rounded-2xl border border-neutral-border bg-white p-5 shadow-sm shadow-charcoal/[0.02]" key={vehicle.vehicle_id}>
            <div className="flex items-start justify-between gap-3">
              <div><p className="font-mono text-xs font-semibold uppercase tracking-wider text-brand-red">{vehicle.registration_number}</p><h3 className="mt-2 text-base font-semibold text-charcoal">{[vehicle.manufacturer, vehicle.model_name].filter(Boolean).join(" ")}</h3><p className="mt-1 text-xs text-neutral-muted">{vehicle.model_year || "Year not recorded"} · {vehicle.vehicle_category || "Category not recorded"}</p></div>
              <span aria-hidden="true" className="grid h-9 w-9 place-items-center rounded-xl bg-neutral-canvas text-xs font-bold text-neutral-muted">VH</span>
            </div>
            {vehicle.backfill_conflicts?.length ? <p className="mt-3 text-xs font-medium text-amber-800">Legacy details need verification</p> : null}
            <div className="mt-5 flex items-center justify-between border-t border-neutral-border pt-4">
              <p className="text-xs text-neutral-muted">Registered {vehicle.registration_date ? formatDate(vehicle.registration_date) : "date not recorded"}</p>
              <Link className="text-xs font-semibold text-brand-red hover:underline" to={`/vehicles/${vehicle.vehicle_id}`}>Vehicle profile →</Link>
            </div>
          </article>)}
        </div> : <EmptyState description="Register a vehicle to keep its service history and details connected to this customer." title="No vehicles linked" action={canManageVehicles ? <Button onClick={() => setEditor({ mode: "vehicle-create" })} variant="primary">Register vehicle</Button> : null} />}
      </section>

      <section className="space-y-4">
        <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-red">Workshop history</p><h2 className="mt-1 text-xl font-semibold text-charcoal">Service history <span className="text-neutral-muted">({serviceHistory.length})</span></h2><p className="mt-1 text-xs leading-5 text-neutral-muted">All linked records are shown. Legacy records with ambiguous customer details remain unlinked pending manual association.</p></div>
        <ServiceHistory records={serviceHistory} />
      </section>

      {editor?.mode === "customer-edit" ? <CustomerFormModal customer={customer} onClose={() => setEditor(null)} onSaved={handleCustomerSaved} /> : null}
      {editor?.mode === "vehicle-create" ? <VehicleFormModal customer={customer} onClose={() => setEditor(null)} onSaved={handleVehicleSaved} /> : null}
    </div>
  );
}

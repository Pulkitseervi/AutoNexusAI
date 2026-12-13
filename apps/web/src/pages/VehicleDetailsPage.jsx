import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { ServiceHistory, VehicleFormModal } from "../components/customer-vehicle.jsx";
import { Button, formatDate, LoadingState, Notice } from "../components/ui.jsx";
import { apiRequest } from "../lib/api.js";

export default function VehicleDetailsPage() {
  const { vehicleId } = useParams();
  const { permissions } = useAuth();
  const canManage = permissions.includes("vehicles.manage");
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editing, setEditing] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setProfile(await apiRequest(`/api/vehicles/${vehicleId}`));
    } catch (loadError) {
      setError(loadError.message || "Could not load this vehicle profile.");
    } finally {
      setLoading(false);
    }
  }, [vehicleId]);

  useEffect(() => { loadProfile(); }, [loadProfile]);

  function handleSaved() {
    setEditing(false);
    setSuccess("Vehicle details updated.");
    loadProfile();
  }

  if (loading && !profile) return <LoadingState label="Loading vehicle profile" />;
  if (error && !profile) return <div className="space-y-4"><Link className="text-sm font-semibold text-brand-red" to="/vehicles">← Vehicles</Link><Notice tone="error">{error} <button className="ml-2 font-semibold underline" onClick={loadProfile} type="button">Try again</button></Notice></div>;
  if (!profile) return null;

  const { item: vehicle, serviceHistory = [] } = profile;
  const customer = vehicle.customers;
  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-muted hover:text-brand-red" to="/vehicles"><span aria-hidden="true">←</span> Vehicles</Link>
        {canManage ? <Button onClick={() => setEditing(true)}>Edit vehicle</Button> : null}
      </div>
      {success ? <Notice className="flex items-center justify-between gap-3" tone="success"><span>{success}</span><button aria-label="Dismiss" className="font-semibold" onClick={() => setSuccess("")} type="button">×</button></Notice> : null}
      {error ? <Notice tone="error">{error} <button className="ml-2 font-semibold underline" onClick={loadProfile} type="button">Refresh</button></Notice> : null}
      {vehicle.backfill_conflicts?.length ? <Notice tone="warning">Conflicting legacy service snapshots were left blank for manual verification: {vehicle.backfill_conflicts.map((field) => ({ manufacturer: "manufacturer", model_name: "model name", model_year: "model year" }[field] ?? field)).join(", ")}.</Notice> : null}

      <section className="rounded-3xl border border-neutral-border bg-white p-5 shadow-sm shadow-charcoal/[0.025] sm:p-7">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-red">Vehicle profile</p>
            <h1 className="mt-2 font-mono text-2xl font-semibold uppercase tracking-[0.06em] text-charcoal sm:text-3xl">{vehicle.registration_number}</h1>
            <p className="mt-2 text-lg font-medium text-neutral-muted">{[vehicle.manufacturer, vehicle.model_name].filter(Boolean).join(" ")}</p>
          </div>
          <div className="grid gap-3 rounded-2xl bg-neutral-canvas p-4 sm:min-w-64">
            <div><p className="text-[10px] font-bold uppercase tracking-wider text-neutral-muted">Model year</p><p className="mt-1 text-sm font-semibold text-charcoal">{vehicle.model_year || "Not recorded"}</p></div>
            <div><p className="text-[10px] font-bold uppercase tracking-wider text-neutral-muted">Category</p><p className="mt-1 text-sm font-semibold text-charcoal">{vehicle.vehicle_category || "Not recorded"}</p></div>
          </div>
        </div>
        <div className="mt-6 grid gap-4 border-t border-neutral-border pt-5 sm:grid-cols-2 lg:grid-cols-3">
          <div><p className="text-xs font-semibold text-neutral-muted">Registration date</p><p className="mt-1.5 text-sm text-charcoal">{vehicle.registration_date ? formatDate(vehicle.registration_date) : "Not recorded"}</p></div>
          <div><p className="text-xs font-semibold text-neutral-muted">Chassis number</p><p className="mt-1.5 break-all font-mono text-sm text-charcoal">{vehicle.chassis_number || "Not provided"}</p></div>
          <div><p className="text-xs font-semibold text-neutral-muted">Engine number</p><p className="mt-1.5 break-all font-mono text-sm text-charcoal">{vehicle.engine_number || "Not provided"}</p></div>
          {vehicle.source_system ? <div><p className="text-xs font-semibold text-neutral-muted">Imported identifier</p><p className="mt-1.5 text-sm text-charcoal">{vehicle.source_system} · <span className="font-mono text-xs">{vehicle.source_reference}</span></p></div> : null}
        </div>
      </section>

      <section className="rounded-2xl border border-neutral-border bg-white p-5 sm:p-6">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-red">Registered owner</p>
        {customer ? <div className="mt-3 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div><Link className="text-lg font-semibold text-charcoal hover:text-brand-red" to={`/customers/${customer.customer_id}`}>{customer.full_name}</Link><p className="mt-1 text-sm text-neutral-muted">{customer.mobile_number}{customer.email ? ` · ${customer.email}` : ""}</p><p className="mt-1 text-xs text-neutral-muted">{customer.address || "Address not provided"}</p></div>
          <Link className="inline-flex min-h-10 items-center justify-center rounded-xl border border-neutral-border px-4 py-2 text-sm font-semibold text-charcoal hover:border-brand-red/40 hover:text-brand-red" to={`/customers/${customer.customer_id}`}>Open customer profile</Link>
        </div> : <p className="mt-3 text-sm text-neutral-muted">Customer information is unavailable.</p>}
      </section>

      <section className="space-y-4">
        <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-red">Workshop history</p><h2 className="mt-1 text-xl font-semibold text-charcoal">Service history <span className="text-neutral-muted">({serviceHistory.length})</span></h2><p className="mt-1 text-xs leading-5 text-neutral-muted">All linked records are shown. Legacy records with ambiguous vehicle registrations remain unlinked pending manual association.</p></div>
        <ServiceHistory records={serviceHistory} emptyMessage="Service history will appear when a service record is linked to this vehicle." />
      </section>

      {editing ? <VehicleFormModal vehicle={vehicle} onClose={() => setEditing(false)} onSaved={handleSaved} /> : null}
    </div>
  );
}

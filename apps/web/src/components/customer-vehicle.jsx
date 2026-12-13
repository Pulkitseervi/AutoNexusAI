import { useEffect, useState } from "react";
import { Link } from "react-router";
import { apiRequest } from "../lib/api.js";
import {
  Button,
  EmptyState,
  Field,
  formatDate,
  inputClassName,
  Modal,
  Notice,
  Spinner,
  StatusBadge,
} from "./ui.jsx";

const blankCustomer = () => ({
  fullName: "",
  mobileNumber: "",
  email: "",
  address: "",
  sourceSystem: "",
  sourceReference: "",
});

const blankVehicle = () => ({
  customerId: "",
  registrationNumber: "",
  manufacturer: "",
  modelName: "",
  modelYear: "",
  chassisNumber: "",
  engineNumber: "",
  vehicleCategory: "",
  registrationDate: new Date().toISOString().slice(0, 10),
  sourceSystem: "",
  sourceReference: "",
});

function sourcePairIsValid(values) {
  return Boolean(values.sourceSystem.trim()) === Boolean(values.sourceReference.trim());
}

export function CustomerFormModal({ customer = null, onClose, onSaved }) {
  const [form, setForm] = useState(() => customer ? {
    fullName: customer.full_name ?? "",
    mobileNumber: customer.mobile_number ?? "",
    email: customer.email ?? "",
    address: customer.address ?? "",
    sourceSystem: customer.source_system ?? "",
    sourceReference: customer.source_reference ?? "",
  } : blankCustomer());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (!sourcePairIsValid(form)) {
      setError("Enter both source system and source reference, or leave both blank.");
      return;
    }
    setError("");
    setBusy(true);
    const payload = {
      fullName: form.fullName.trim(),
      mobileNumber: form.mobileNumber.trim(),
      email: form.email.trim() || null,
      address: form.address.trim() || null,
      sourceSystem: form.sourceSystem.trim() || null,
      sourceReference: form.sourceReference.trim() || null,
    };
    try {
      const response = await apiRequest(customer ? `/api/customers/${customer.customer_id}` : "/api/customers", {
        method: customer ? "PATCH" : "POST",
        body: payload,
      });
      onSaved(response.item);
    } catch (saveError) {
      setError(saveError.message || "Could not save the customer.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal description="Customer details are available only to authenticated users with customer permissions." onClose={() => !busy && onClose()} title={customer ? "Edit customer" : "Add customer"}>
      <form className="space-y-5" onSubmit={submit}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field htmlFor="customer-full-name" label="Customer name" required>
            <input autoFocus autoComplete="name" className={inputClassName} id="customer-full-name" maxLength={160} onChange={(event) => setForm({ ...form, fullName: event.target.value })} required value={form.fullName} />
          </Field>
          <Field htmlFor="customer-mobile-number" label="Mobile number" required>
            <input autoComplete="tel" className={inputClassName} id="customer-mobile-number" maxLength={80} onChange={(event) => setForm({ ...form, mobileNumber: event.target.value })} required value={form.mobileNumber} />
          </Field>
          <Field htmlFor="customer-email" label="Email">
            <input autoComplete="email" className={inputClassName} id="customer-email" maxLength={254} onChange={(event) => setForm({ ...form, email: event.target.value })} type="email" value={form.email} />
          </Field>
          <Field className="sm:col-span-2" htmlFor="customer-address" label="Address">
            <textarea autoComplete="street-address" className={`${inputClassName} min-h-20 resize-y`} id="customer-address" maxLength={2000} onChange={(event) => setForm({ ...form, address: event.target.value })} value={form.address} />
          </Field>
        </div>
        <details className="rounded-xl border border-neutral-border px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-charcoal">Import identifiers (optional)</summary>
          <p className="mt-2 text-xs leading-5 text-neutral-muted">Keep the original source identifiers here when records are entered from another system. No vehicle catalogue is assumed.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field htmlFor="customer-source-system" label="Source system">
              <input className={inputClassName} id="customer-source-system" maxLength={80} onChange={(event) => setForm({ ...form, sourceSystem: event.target.value })} value={form.sourceSystem} />
            </Field>
            <Field htmlFor="customer-source-reference" label="Source customer ID">
              <input className={inputClassName} id="customer-source-reference" maxLength={160} onChange={(event) => setForm({ ...form, sourceReference: event.target.value })} value={form.sourceReference} />
            </Field>
          </div>
        </details>
        <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy} type="submit" variant="primary">{busy ? <Spinner label="Saving…" /> : customer ? "Save changes" : "Add customer"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function VehicleFormModal({ vehicle = null, customer = null, onClose, onSaved }) {
  const conflictLabels = (vehicle?.backfill_conflicts ?? []).map((field) => ({
    manufacturer: "manufacturer",
    model_name: "model name",
    model_year: "model year",
  }[field] ?? field));
  const [form, setForm] = useState(() => vehicle ? {
    customerId: vehicle.customer_id ?? "",
    registrationNumber: vehicle.registration_number ?? "",
    manufacturer: vehicle.manufacturer ?? "",
    modelName: vehicle.model_name ?? "",
    modelYear: vehicle.model_year == null ? "" : String(vehicle.model_year),
    chassisNumber: vehicle.chassis_number ?? "",
    engineNumber: vehicle.engine_number ?? "",
    vehicleCategory: vehicle.vehicle_category ?? "",
    registrationDate: vehicle.registration_date ?? "",
    sourceSystem: vehicle.source_system ?? "",
    sourceReference: vehicle.source_reference ?? "",
  } : { ...blankVehicle(), customerId: customer?.customer_id ?? "" });
  const currentCustomer = vehicle?.customers ?? customer;
  const [customerOptions, setCustomerOptions] = useState(currentCustomer ? [currentCustomer] : []);
  const [customerQuery, setCustomerQuery] = useState(currentCustomer?.full_name ?? "");
  const [customerLoading, setCustomerLoading] = useState(false);
  const [customerError, setCustomerError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      setCustomerLoading(true);
      setCustomerError("");
      const query = new URLSearchParams({ limit: "30" });
      if (customerQuery.trim()) query.set("search", customerQuery.trim());
      try {
        const result = await apiRequest(`/api/customers?${query.toString()}`);
        if (active) {
          const options = result.items ?? [];
          if (currentCustomer && !options.some((item) => item.customer_id === currentCustomer.customer_id)) {
            options.unshift(currentCustomer);
          }
          setCustomerOptions(options);
        }
      } catch (loadError) {
        if (active) setCustomerError(loadError.message || "Could not load customers.");
      } finally {
        if (active) setCustomerLoading(false);
      }
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [customerQuery, currentCustomer]);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (!sourcePairIsValid(form)) {
      setError("Enter both source system and source reference, or leave both blank.");
      return;
    }
    setError("");
    setBusy(true);
    const payload = {
      ...form,
      registrationNumber: form.registrationNumber.trim(),
      manufacturer: form.manufacturer.trim(),
      modelName: form.modelName.trim(),
      modelYear: form.modelYear === "" ? null : Number(form.modelYear),
      chassisNumber: form.chassisNumber.trim() || null,
      engineNumber: form.engineNumber.trim() || null,
      vehicleCategory: form.vehicleCategory.trim(),
      sourceSystem: form.sourceSystem.trim() || null,
      sourceReference: form.sourceReference.trim() || null,
    };
    try {
      const response = await apiRequest(vehicle ? `/api/vehicles/${vehicle.vehicle_id}` : "/api/vehicles", {
        method: vehicle ? "PATCH" : "POST",
        body: payload,
      });
      onSaved(response.item);
    } catch (saveError) {
      setError(saveError.message || "Could not save the vehicle.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal description="Manufacturer, model and category are entered as supplied. No make/model catalogue is assumed." onClose={() => !busy && onClose()} size="max-w-3xl" title={vehicle ? "Edit vehicle" : "Register vehicle"}>
      <form className="space-y-5" onSubmit={submit}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        {conflictLabels.length ? <Notice tone="warning">Conflicting legacy service snapshots were left blank for manual verification: {conflictLabels.join(", ")}.</Notice> : null}
        <Field htmlFor="vehicle-customer" label="Customer" required>
          <input aria-label="Search customer by name or mobile" autoComplete="off" className={inputClassName} id="vehicle-customer" onChange={(event) => { setCustomerQuery(event.target.value); setForm({ ...form, customerId: "" }); }} placeholder="Search customer name or mobile number" value={customerQuery} />
          <select aria-label="Select existing customer" className={`${inputClassName} mt-2`} onChange={(event) => {
            const selected = customerOptions.find((item) => item.customer_id === event.target.value);
            setForm({ ...form, customerId: event.target.value });
            if (selected) setCustomerQuery(selected.full_name);
          }} required value={form.customerId}>
            <option value="">Choose an existing customer</option>
            {customerOptions.map((item) => <option key={item.customer_id} value={item.customer_id}>{item.full_name} · {item.mobile_number}</option>)}
          </select>
          {customerLoading ? <p className="mt-1.5 text-xs text-neutral-muted">Searching customers…</p> : null}
          {customerError ? <p className="mt-1.5 text-xs text-red-700">{customerError}</p> : null}
          {!customerLoading && !customerError && !customerOptions.length ? <p className="mt-1.5 text-xs text-neutral-muted">No customer matches. Add the customer before registering a vehicle.</p> : null}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field htmlFor="vehicle-registration-number" label="Registration number" required>
            <input autoFocus className={inputClassName} id="vehicle-registration-number" maxLength={80} onChange={(event) => setForm({ ...form, registrationNumber: event.target.value })} required value={form.registrationNumber} />
          </Field>
          <Field htmlFor="vehicle-manufacturer" label="Manufacturer" required={!vehicle}>
            <input className={inputClassName} id="vehicle-manufacturer" maxLength={120} onChange={(event) => setForm({ ...form, manufacturer: event.target.value })} required={!vehicle} value={form.manufacturer} />
          </Field>
          <Field htmlFor="vehicle-model-name" label="Model name" required={!vehicle}>
            <input className={inputClassName} id="vehicle-model-name" maxLength={120} onChange={(event) => setForm({ ...form, modelName: event.target.value })} required={!vehicle} value={form.modelName} />
          </Field>
          <Field htmlFor="vehicle-model-year" label="Model year">
            <input className={inputClassName} id="vehicle-model-year" max="2200" min="1886" onChange={(event) => setForm({ ...form, modelYear: event.target.value })} type="number" value={form.modelYear} />
          </Field>
          <Field htmlFor="vehicle-category" hint="Free text; no category catalogue is assumed." label="Vehicle category" required={!vehicle}>
            <input className={inputClassName} id="vehicle-category" maxLength={100} onChange={(event) => setForm({ ...form, vehicleCategory: event.target.value })} required={!vehicle} value={form.vehicleCategory} />
          </Field>
          <Field htmlFor="vehicle-registration-date" label="Registration date" required={!vehicle}>
            <input className={inputClassName} id="vehicle-registration-date" onChange={(event) => setForm({ ...form, registrationDate: event.target.value })} required={!vehicle} type="date" value={form.registrationDate} />
          </Field>
          <Field htmlFor="vehicle-chassis" label="Chassis number (optional)">
            <input className={inputClassName} id="vehicle-chassis" maxLength={120} onChange={(event) => setForm({ ...form, chassisNumber: event.target.value })} value={form.chassisNumber} />
          </Field>
          <Field htmlFor="vehicle-engine" label="Engine number (optional)">
            <input className={inputClassName} id="vehicle-engine" maxLength={120} onChange={(event) => setForm({ ...form, engineNumber: event.target.value })} value={form.engineNumber} />
          </Field>
        </div>
        <details className="rounded-xl border border-neutral-border px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-charcoal">Import identifiers (optional)</summary>
          <p className="mt-2 text-xs leading-5 text-neutral-muted">Preserve a source vehicle identifier for later data imports.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field htmlFor="vehicle-source-system" label="Source system">
              <input className={inputClassName} id="vehicle-source-system" maxLength={80} onChange={(event) => setForm({ ...form, sourceSystem: event.target.value })} value={form.sourceSystem} />
            </Field>
            <Field htmlFor="vehicle-source-reference" label="Source vehicle ID">
              <input className={inputClassName} id="vehicle-source-reference" maxLength={160} onChange={(event) => setForm({ ...form, sourceReference: event.target.value })} value={form.sourceReference} />
            </Field>
          </div>
        </details>
        <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy} type="submit" variant="primary">{busy ? <Spinner label="Saving…" /> : vehicle ? "Save changes" : "Register vehicle"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function ServiceHistory({ records, emptyMessage = "Service history will appear when a service is linked to this record." }) {
  if (!records?.length) return <EmptyState description={emptyMessage} title="No service history yet" />;
  return (
    <div className="divide-y divide-neutral-border overflow-hidden rounded-2xl border border-neutral-border bg-white">
      {records.map((service) => <article className="p-4 sm:p-5" key={service.service_id}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-charcoal">{formatDate(service.confirmed_at || service.created_at)}</p>
            <p className="mt-1 text-xs text-neutral-muted">{service.job_card_reference ? `Job card ${service.job_card_reference}` : `Service ${service.service_id.slice(0, 8)}`}</p>
          </div>
          <StatusBadge status={service.status} />
        </div>
        <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-charcoal/85">{service.service_description}</p>
        {service.parts?.length ? <>
          <p className="mt-3 text-[10px] font-bold uppercase tracking-wider text-neutral-muted">{service.status === "confirmed" ? "Parts used" : service.status === "draft" ? "Parts selected" : "Parts recorded"}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {service.parts.map((line) => <span className="rounded-lg bg-neutral-canvas px-2.5 py-1.5 text-xs text-charcoal" key={line.part_id}>
              {line.part?.name ?? "Spare part"} · {line.part?.part_number ?? line.part_id.slice(0, 8)} × {line.quantity}
            </span>)}
          </div>
        </> : <p className="mt-3 text-xs text-neutral-muted">No parts are recorded for this service.</p>}
        {service.vehicle_id ? <Link className="mt-3 inline-flex text-xs font-semibold text-brand-red hover:underline" to={`/vehicles/${service.vehicle_id}`}>Open vehicle profile</Link> : null}
        {service.cancelled_at ? <p className="mt-2 text-xs text-neutral-muted">Cancelled {formatDate(service.cancelled_at)}</p> : null}
      </article>)}
    </div>
  );
}

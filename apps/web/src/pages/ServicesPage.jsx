import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { apiRequest } from "../lib/api.js";
import { completeOperation, operationKeyFor } from "../lib/operations.js";
import {
  Button,
  EmptyState,
  Field,
  formatDate,
  inputClassName,
  LoadingState,
  Modal,
  Notice,
  Spinner,
  StatusBadge,
} from "../components/ui.jsx";

const emptyForm = () => ({
  customerName: "",
  customerPhone: "",
  customerId: "",
  vehicleId: "",
  vehicleMake: "",
  vehicleModel: "",
  vehicleYear: "",
  vehicleRegistration: "",
  serviceDescription: "",
  parts: [],
});

function normalizeMobile(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function normalizeRegistration(value) {
  return String(value ?? "").toUpperCase().replace(/[\s-]+/g, "");
}

function formFromService(service, customers) {
  const matchingCustomers = service.customer_phone
    ? customers.filter((customer) => normalizeMobile(customer.mobile_number) === normalizeMobile(service.customer_phone))
    : [];
  const customer = matchingCustomers.length === 1 ? matchingCustomers[0] : null;
  return {
    customerName: service.customer_name ?? "",
    customerPhone: service.customer_phone ?? "",
    customerId: customer?.customer_id ?? "",
    vehicleId: "",
    vehicleMake: service.vehicle_make ?? "",
    vehicleModel: service.vehicle_model ?? "",
    vehicleYear: service.vehicle_year == null ? "" : String(service.vehicle_year),
    vehicleRegistration: service.vehicle_registration ?? "",
    serviceDescription: service.service_description ?? "",
    parts: (service.parts ?? []).map((line) => ({
      partId: line.part_id,
      quantity: String(line.quantity),
    })),
  };
}

function toPayload(form) {
  const parts = form.parts
    .filter((line) => line.partId || line.quantity)
    .map((line) => ({ partId: line.partId, quantity: Number(line.quantity) }));
  return {
    customerName: form.customerName.trim(),
    customerPhone: form.customerPhone.trim() || null,
    vehicleMake: form.vehicleMake.trim() || null,
    vehicleModel: form.vehicleModel.trim(),
    vehicleYear: form.vehicleYear === "" ? null : Number(form.vehicleYear),
    vehicleRegistration: form.vehicleRegistration.trim() || null,
    serviceDescription: form.serviceDescription.trim(),
    parts,
  };
}

function serviceMatches(service, query) {
  if (!query) return true;
  const searchable = [
    service.customer_name,
    service.customer_phone,
    service.vehicle_make,
    service.vehicle_model,
    service.vehicle_registration,
    service.service_description,
    service.status,
  ].filter(Boolean).join(" ").toLowerCase();
  return searchable.includes(query.toLowerCase());
}

export default function ServicesPage() {
  const { permissions, user } = useAuth();
  const canCreate = permissions.includes("service_records.create");
  const canUpdate = permissions.includes("service_records.update");
  const canReadParts = permissions.includes("inventory.parts.read");
  const [services, setServices] = useState([]);
  const [parts, setParts] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [customerCatalogError, setCustomerCatalogError] = useState("");
  const [vehicleOptions, setVehicleOptions] = useState([]);
  const [vehicleOptionsLoading, setVehicleOptionsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dialogService, setDialogService] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState("");
  const [formBusy, setFormBusy] = useState(false);
  const [cancelService, setCancelService] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyAction, setBusyAction] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    const requests = await Promise.allSettled([
      apiRequest("/api/services"),
      canReadParts ? apiRequest("/api/inventory/parts") : Promise.resolve({ items: [] }),
      apiRequest("/api/customers?limit=100"),
    ]);
    const [serviceResult, partsResult, customerResult] = requests;
    if (serviceResult.status === "fulfilled") {
      setServices(serviceResult.value.items ?? []);
    } else {
      setServices([]);
      setLoadError(serviceResult.reason?.message || "Could not load service records.");
    }
    if (partsResult.status === "fulfilled") {
      setParts(partsResult.value.items ?? []);
    } else {
      setParts([]);
      setLoadError((current) => current || partsResult.reason?.message || "Could not load available spare parts.");
    }
    if (customerResult.status === "fulfilled") {
      setCustomers(customerResult.value.items ?? []);
      setCustomerCatalogError("");
    } else {
      setCustomers([]);
      setCustomerCatalogError("Customer and vehicle selection is unavailable. You can still enter the customer and vehicle details manually.");
    }
    setLoading(false);
  }, [canReadParts]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const visibleServices = useMemo(() => services.filter((service) =>
    (statusFilter === "all" || service.status === statusFilter)
      && serviceMatches(service, query.trim())), [services, statusFilter, query]);
  const serviceCounts = useMemo(() => services.reduce((counts, item) => {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
    return counts;
  }, {}), [services]);
  const partNames = useMemo(() => new Map(parts.map((part) => [part.part_id, part.name])), [parts]);

  function openCreate() {
    setForm(emptyForm());
    setFormError("");
    setDialogService(null);
    setDialogService({ mode: "create" });
  }

  function openEdit(service) {
    setForm(formFromService(service, customers));
    setFormError("");
    setDialogService({ mode: "edit", service });
  }

  useEffect(() => {
    if (!form.customerId) {
      setVehicleOptions([]);
      setVehicleOptionsLoading(false);
      return undefined;
    }
    let active = true;
    setVehicleOptionsLoading(true);
    apiRequest(`/api/vehicles?customerId=${encodeURIComponent(form.customerId)}&limit=100`)
      .then((result) => {
        if (!active) return;
        const options = result.items ?? [];
        setVehicleOptions(options);
        if (form.vehicleRegistration) {
          const matchingVehicles = options.filter((vehicle) => normalizeRegistration(vehicle.registration_number) === normalizeRegistration(form.vehicleRegistration));
          if (matchingVehicles.length === 1) {
            setForm((current) => ({ ...current, vehicleId: matchingVehicles[0].vehicle_id }));
          }
        }
      })
      .catch(() => { if (active) setVehicleOptions([]); })
      .finally(() => { if (active) setVehicleOptionsLoading(false); });
    return () => { active = false; };
  }, [form.customerId]);

  function selectCustomer(customerId) {
    const customer = customers.find((item) => item.customer_id === customerId);
    setForm((current) => ({
      ...current,
      customerId,
      vehicleId: "",
      customerName: customer?.full_name ?? current.customerName,
      customerPhone: customer?.mobile_number ?? current.customerPhone,
      vehicleMake: "",
      vehicleModel: "",
      vehicleYear: "",
      vehicleRegistration: "",
    }));
  }

  function selectVehicle(vehicleId) {
    const vehicle = vehicleOptions.find((item) => item.vehicle_id === vehicleId);
    setForm((current) => ({
      ...current,
      vehicleId,
      vehicleMake: vehicle?.manufacturer ?? current.vehicleMake,
      vehicleModel: vehicle?.model_name ?? current.vehicleModel,
      vehicleYear: vehicle?.model_year == null ? "" : String(vehicle.model_year),
      vehicleRegistration: vehicle?.registration_number ?? current.vehicleRegistration,
    }));
  }

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function updatePartLine(index, field, value) {
    setForm((current) => ({
      ...current,
      parts: current.parts.map((line, lineIndex) => lineIndex === index ? { ...line, [field]: value } : line),
    }));
  }

  function addPartLine() {
    setForm((current) => ({ ...current, parts: [...current.parts, { partId: "", quantity: "1" }] }));
  }

  function removePartLine(index) {
    setForm((current) => ({ ...current, parts: current.parts.filter((_, lineIndex) => lineIndex !== index) }));
  }

  async function submitService(event) {
    event.preventDefault();
    if (formBusy || !dialogService) return;
    setFormError("");
    const payload = toPayload(form);
    const invalidPart = payload.parts.some((line) => !line.partId || !Number.isInteger(line.quantity) || line.quantity <= 0);
    const duplicatePart = new Set(payload.parts.map((line) => line.partId)).size !== payload.parts.length;
    if (!payload.customerName || !payload.vehicleModel || !payload.serviceDescription) {
      setFormError("Enter the customer name, vehicle model and service description.");
      return;
    }
    if (payload.vehicleYear !== null && (!Number.isInteger(payload.vehicleYear) || payload.vehicleYear < 1900 || payload.vehicleYear > 2200)) {
      setFormError("Vehicle year must be a whole number between 1900 and 2200.");
      return;
    }
    if (invalidPart) {
      setFormError("Choose a spare part and enter a positive whole-number quantity for each part line.");
      return;
    }
    if (duplicatePart) {
      setFormError("Each spare part can appear only once. Combine its quantity into one line.");
      return;
    }

    setFormBusy(true);
    const editing = dialogService.mode === "edit";
    const serviceId = editing ? dialogService.service.service_id : null;
    const scope = `${user.id}:service:${editing ? `update:${serviceId}` : "create"}`;
    try {
      const operationKey = await operationKeyFor(scope, payload);
      await apiRequest(editing ? `/api/services/${serviceId}` : "/api/services", {
        method: editing ? "PATCH" : "POST",
        body: { ...payload, operationKey },
      });
      completeOperation(scope, operationKey);
      setDialogService(null);
      setSuccessMessage(editing ? "Service record updated. Stock changes were adjusted by the service system." : "Draft service record created.");
      await loadData();
    } catch (error) {
      setFormError(/insufficient stock|negative stock/i.test(error.message)
        ? `Insufficient stock: ${error.message}`
        : error.message || "Could not save the service record.");
    } finally {
      setFormBusy(false);
    }
  }

  async function confirmService(service) {
    if (busyAction) return;
    setActionError("");
    setSuccessMessage("");
    const scope = `${user.id}:service:${service.service_id}:confirm`;
    setBusyAction(`${service.service_id}:confirm`);
    try {
      const operationKey = await operationKeyFor(scope, { serviceId: service.service_id });
      await apiRequest(`/api/services/${service.service_id}/confirm`, {
        method: "POST",
        body: { operationKey },
      });
      completeOperation(scope, operationKey);
      setSuccessMessage("Service confirmed and spare parts deducted from inventory.");
      await loadData();
    } catch (error) {
      setActionError(/insufficient stock|negative stock/i.test(error.message)
        ? `Insufficient stock: ${error.message}`
        : error.message || "Could not confirm this service.");
    } finally {
      setBusyAction("");
    }
  }

  async function submitCancellation(event) {
    event.preventDefault();
    if (busyAction || !cancelService) return;
    const reason = cancelReason.trim();
    if (!reason) {
      setActionError("Add a reason before cancelling the service.");
      return;
    }
    setActionError("");
    setSuccessMessage("");
    const service = cancelService;
    const scope = `${user.id}:service:${service.service_id}:cancel`;
    setBusyAction(`${service.service_id}:cancel`);
    try {
      const operationKey = await operationKeyFor(scope, { serviceId: service.service_id, reason });
      await apiRequest(`/api/services/${service.service_id}/cancel`, {
        method: "POST",
        body: { operationKey, reason },
      });
      completeOperation(scope, operationKey);
      setCancelService(null);
      setCancelReason("");
      setSuccessMessage(service.status === "confirmed"
        ? "Service cancelled and its spare parts restored to inventory."
        : "Draft service cancelled.");
      await loadData();
    } catch (error) {
      setActionError(error.message || "Could not cancel this service.");
    } finally {
      setBusyAction("");
    }
  }

  return (
    <div className="space-y-7">
      <section className="flex flex-col justify-between gap-5 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">Workshop workflow</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.035em] text-charcoal sm:text-4xl">Service records</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">Prepare jobs as drafts, then confirm completed work to post spare-part usage to inventory.</p>
        </div>
        {canCreate ? <Button onClick={openCreate} variant="primary">Create service</Button> : null}
      </section>

      {successMessage ? <Notice className="flex items-start justify-between gap-4" tone="success">
        <span>{successMessage}</span>
        <button aria-label="Dismiss message" className="font-semibold" onClick={() => setSuccessMessage("")} type="button">×</button>
      </Notice> : null}
      {actionError ? <Notice tone="error">{actionError}</Notice> : null}
      {loadError ? <Notice tone="error">{loadError} <button className="ml-2 font-semibold underline" onClick={loadData} type="button">Try again</button></Notice> : null}

      <section className="flex flex-col justify-between gap-4 rounded-2xl border border-neutral-border bg-white p-5 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-sm font-semibold text-charcoal">Job cards and service revenue</h2>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-neutral-muted">Scan a job-card PDF or workshop Excel report for extraction review, or enter its verified revenue through the financial workflow. Operational service records remain separate from posted financial transactions.</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {permissions.includes("financial.upload.create") ? <Link className="inline-flex min-h-10 items-center justify-center rounded-xl bg-brand-red px-4 py-2 text-sm font-semibold text-white" to="/document-scanner?source=services">Scan job card / report</Link> : null}
          {permissions.includes("financial.revenue.create") ? <Link className="inline-flex min-h-10 items-center justify-center rounded-xl border border-neutral-border px-4 py-2 text-sm font-semibold text-charcoal" to="/financials?entry=service">Enter service revenue</Link> : null}
        </div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[["All records", services.length], ["Draft", serviceCounts.draft ?? 0], ["Confirmed", serviceCounts.confirmed ?? 0], ["Cancelled", serviceCounts.cancelled ?? 0]].map(([label, value], index) => (
          <div className="rounded-2xl border border-neutral-border bg-white p-5 shadow-sm shadow-charcoal/[0.02]" key={label}>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-muted">{label}</p>
            <p className={`mt-3 text-3xl font-semibold tracking-tight ${index === 1 && value ? "text-brand-red" : "text-charcoal"}`}>{loading ? "—" : value}</p>
          </div>
        ))}
      </section>

      <section className="overflow-hidden rounded-2xl border border-neutral-border bg-white shadow-sm shadow-charcoal/[0.02]">
        <div className="flex flex-col gap-4 border-b border-neutral-border p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <h2 className="text-base font-semibold text-charcoal">Recent service work</h2>
            <p className="mt-1 text-xs text-neutral-muted">Showing records returned by the service API.</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input aria-label="Search service records" className={`${inputClassName} sm:w-64`} onChange={(event) => setQuery(event.target.value)} placeholder="Search customer or vehicle" value={query} />
            <select aria-label="Filter by status" className={`${inputClassName} sm:w-40`} onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="all">All statuses</option>
              <option value="draft">Draft</option>
              <option value="confirmed">Confirmed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
        </div>

        {loading ? <div className="p-4 sm:p-5"><LoadingState label="Loading service records" /></div>
          : visibleServices.length === 0 ? <div className="p-4 sm:p-5">
            <EmptyState
              title={services.length ? "No matching service records" : "No service records yet"}
              description={services.length ? "Try another search or status filter." : "Create a draft when a customer brings in a vehicle for service."}
              action={!services.length && canCreate ? <Button onClick={openCreate} variant="primary">Create service</Button> : null}
            />
          </div>
            : <div className="divide-y divide-neutral-border">
              {visibleServices.map((service) => {
                const busy = busyAction.startsWith(`${service.service_id}:`);
                return (
                  <article className="p-4 sm:p-5" key={service.service_id}>
                    <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h3 className="text-base font-semibold text-charcoal">{service.customer_name}</h3>
                          <StatusBadge status={service.status} />
                          <span className="text-xs text-neutral-muted">Created {formatDate(service.created_at)}</span>
                        </div>
                        <p className="mt-1.5 text-sm text-neutral-muted">
                          {[service.vehicle_year, service.vehicle_make, service.vehicle_model].filter(Boolean).join(" ") || "Vehicle not specified"}
                          {service.vehicle_registration ? <span className="ml-2 font-medium text-charcoal">· {service.vehicle_registration}</span> : null}
                          {service.customer_phone ? <span className="ml-2">· {service.customer_phone}</span> : null}
                        </p>
                        <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-charcoal/85">{service.service_description}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {(service.parts ?? []).length ? service.parts.map((line) => (
                            <span className="rounded-lg bg-neutral-canvas px-2.5 py-1.5 text-xs text-charcoal" key={line.part_id}>
                              {line.parts?.name ?? partNames.get(line.part_id) ?? "Spare part"} <span className="font-semibold">× {line.quantity}</span>
                            </span>
                          )) : <span className="text-xs text-neutral-muted">No spare parts selected</span>}
                        </div>
                        {service.cancellation_reason ? <p className="mt-3 text-xs text-neutral-muted">Cancellation reason: {service.cancellation_reason}</p> : null}
                      </div>
                      {canUpdate && service.status !== "cancelled" ? (
                        <div className="flex flex-wrap gap-2 lg:justify-end">
                          <Button disabled={Boolean(busyAction) || busy} onClick={() => openEdit(service)}>Edit</Button>
                          {service.status === "draft" ? <Button disabled={Boolean(busyAction) || busy} onClick={() => confirmService(service)} variant="primary">
                            {busyAction === `${service.service_id}:confirm` ? <Spinner label="Confirming…" /> : "Confirm service"}
                          </Button> : null}
                          <Button disabled={Boolean(busyAction) || busy} onClick={() => { setActionError(""); setCancelReason(""); setCancelService(service); }} variant="danger">Cancel</Button>
                        </div>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>}
      </section>

      {dialogService ? (
        <Modal
          description={dialogService.mode === "edit" ? "Updates to confirmed services adjust stock by the difference in each part quantity." : "Parts stay in the draft until the service is confirmed."}
          onClose={() => { if (!formBusy) setDialogService(null); }}
          size="max-w-3xl"
          title={dialogService.mode === "edit" ? "Edit service record" : "Create service record"}
        >
          <form className="space-y-5" onSubmit={submitService}>
            {formError ? <Notice tone="error">{formError}</Notice> : null}
            {customerCatalogError ? <Notice tone="info">{customerCatalogError}</Notice> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field className="sm:col-span-2" htmlFor="service-customer-record" label="Customer record">
                <select className={inputClassName} id="service-customer-record" onChange={(event) => selectCustomer(event.target.value)} value={form.customerId}>
                  <option value="">Enter customer details manually</option>
                  {customers.map((customer) => <option key={customer.customer_id} value={customer.customer_id}>{customer.full_name} · {customer.mobile_number}</option>)}
                </select>
              </Field>
              <Field htmlFor="service-customer" label="Customer name" required>
                <input autoComplete="name" className={inputClassName} id="service-customer" maxLength={160} onChange={(event) => updateForm("customerName", event.target.value)} required value={form.customerName} />
              </Field>
              <Field htmlFor="service-phone" label="Customer phone">
                <input autoComplete="tel" className={inputClassName} id="service-phone" maxLength={50} onChange={(event) => updateForm("customerPhone", event.target.value)} value={form.customerPhone} />
              </Field>
              <Field htmlFor="service-make" label="Vehicle make">
                <input className={inputClassName} id="service-make" maxLength={120} onChange={(event) => updateForm("vehicleMake", event.target.value)} value={form.vehicleMake} />
              </Field>
              <Field htmlFor="service-model" label="Vehicle model" required>
                <input className={inputClassName} id="service-model" maxLength={120} onChange={(event) => updateForm("vehicleModel", event.target.value)} required value={form.vehicleModel} />
              </Field>
              <Field htmlFor="service-year" label="Vehicle year">
                <input className={inputClassName} id="service-year" inputMode="numeric" max="2200" min="1900" onChange={(event) => updateForm("vehicleYear", event.target.value)} type="number" value={form.vehicleYear} />
              </Field>
              <Field htmlFor="service-registration" label="Registration number">
                <input className={inputClassName} id="service-registration" maxLength={80} onChange={(event) => updateForm("vehicleRegistration", event.target.value)} value={form.vehicleRegistration} />
              </Field>
              {form.customerId ? <Field className="sm:col-span-2" htmlFor="service-vehicle-record" label="Customer vehicle">
                <select className={inputClassName} id="service-vehicle-record" onChange={(event) => selectVehicle(event.target.value)} value={form.vehicleId}>
                  <option value="">Enter vehicle details manually</option>
                  {vehicleOptions.map((vehicle) => <option key={vehicle.vehicle_id} value={vehicle.vehicle_id}>{vehicle.registration_number} · {[vehicle.manufacturer, vehicle.model_name].filter(Boolean).join(" ")}</option>)}
                </select>
                {vehicleOptionsLoading ? <p className="mt-1 text-xs text-neutral-muted">Loading customer vehicles…</p> : null}
              </Field> : null}
            </div>
            <Field htmlFor="service-description" label="Service description" required>
              <textarea className={`${inputClassName} min-h-24 resize-y`} id="service-description" maxLength={4000} onChange={(event) => updateForm("serviceDescription", event.target.value)} required value={form.serviceDescription} />
            </Field>

            <div className="rounded-2xl border border-neutral-border p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-charcoal">Spare parts</h3>
                  <p className="mt-1 text-xs leading-5 text-neutral-muted">Select each part once. Stock is checked again when a service is confirmed.</p>
                </div>
                <Button disabled={!parts.length || !canReadParts} onClick={addPartLine}>Add part</Button>
              </div>
              {form.parts.length ? <div className="mt-4 space-y-3">
                {form.parts.map((line, index) => (
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]" key={`service-part-${index}`}>
                    <select aria-label={`Spare part ${index + 1}`} className={inputClassName} onChange={(event) => updatePartLine(index, "partId", event.target.value)} value={line.partId}>
                      <option value="">Choose a spare part</option>
                      {parts.map((part) => <option key={part.part_id} value={part.part_id}>{part.part_number} · {part.name} · {part.available_quantity} available</option>)}
                    </select>
                    <input aria-label={`Quantity for part ${index + 1}`} className={inputClassName} min="1" onChange={(event) => updatePartLine(index, "quantity", event.target.value)} placeholder="Quantity" type="number" value={line.quantity} />
                    <Button aria-label={`Remove part ${index + 1}`} disabled={formBusy} onClick={() => removePartLine(index)} variant="quiet">Remove</Button>
                  </div>
                ))}
              </div> : <p className="mt-4 text-sm text-neutral-muted">No parts selected for this service.</p>}
              {!parts.length ? <p className="mt-3 text-xs text-neutral-muted">No active spare parts are available to select.</p> : null}
            </div>

            <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
              <Button disabled={formBusy} onClick={() => setDialogService(null)}>Close</Button>
              <Button disabled={formBusy} type="submit" variant="primary">{formBusy ? <Spinner label="Saving…" /> : dialogService.mode === "edit" ? "Save changes" : "Create draft"}</Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {cancelService ? (
        <Modal
          description={cancelService.status === "confirmed" ? "This restores the service's current part quantities to inventory and records the cancellation." : "The draft will be marked cancelled. No inventory has been deducted."}
          onClose={() => { if (!busyAction) setCancelService(null); }}
          title="Cancel service"
        >
          <form className="space-y-5" onSubmit={submitCancellation}>
            {actionError ? <Notice tone="error">{actionError}</Notice> : null}
            <p className="text-sm text-charcoal">Cancel the service for <strong>{cancelService.customer_name}</strong>?</p>
            <Field htmlFor="cancellation-reason" label="Reason" required>
              <textarea className={`${inputClassName} min-h-24 resize-y`} id="cancellation-reason" maxLength={1000} onChange={(event) => setCancelReason(event.target.value)} required value={cancelReason} />
            </Field>
            <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
              <Button disabled={Boolean(busyAction)} onClick={() => setCancelService(null)}>Keep service</Button>
              <Button disabled={Boolean(busyAction)} type="submit" variant="danger">{busyAction ? <Spinner label="Cancelling…" /> : "Cancel service"}</Button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}

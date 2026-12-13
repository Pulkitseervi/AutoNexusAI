import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { apiRequest } from "../lib/api.js";
import { completeOperation, operationKeyFor } from "../lib/operations.js";
import {
  Button,
  EmptyState,
  Field,
  formatAmount,
  formatDate,
  inputClassName,
  LoadingState,
  Modal,
  Notice,
  Spinner,
} from "../components/ui.jsx";

const movementLabels = {
  initial_stock: "Initial stock",
  received: "Stock received",
  separate_sale: "Separate sale",
  damaged: "Damaged",
  returned: "Returned",
  correction: "Correction",
  service_use: "Service use",
  service_restore: "Service restored",
};

const emptySupplierForm = () => ({ name: "", contactName: "", email: "", phone: "", address: "", notes: "" });

function stockIsLow(part) {
  return part.minimum_stock > 0 && part.available_quantity <= part.minimum_stock;
}

function buildPartForm(part, purchasePrice) {
  return {
    partNumber: part?.part_number ?? "",
    name: part?.name ?? "",
    category: part?.category ?? "",
    compatibleVehicleModels: (part?.compatible_vehicle_models ?? []).join(", "),
    supplierId: part?.supplier_id ?? "",
    sellingPrice: part?.selling_price === undefined ? "" : String(part.selling_price),
    minimumStock: part?.minimum_stock === undefined ? "0" : String(part.minimum_stock),
    purchasePrice: purchasePrice === undefined || purchasePrice === null ? "" : String(purchasePrice),
  };
}

function InventoryMetric({ label, value, hint, accent = false }) {
  return (
    <div className="rounded-2xl border border-neutral-border bg-white p-5 shadow-sm shadow-charcoal/[0.02]">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-muted">{label}</p>
      <p className={`mt-3 text-3xl font-semibold tracking-tight ${accent ? "text-brand-red" : "text-charcoal"}`}>{value}</p>
      {hint ? <p className="mt-2 text-xs text-neutral-muted">{hint}</p> : null}
    </div>
  );
}

export default function InventoryPage() {
  const { permissions, user } = useAuth();
  const canManageParts = permissions.includes("inventory.parts.manage");
  const canManageSuppliers = permissions.includes("inventory.suppliers.manage");
  const canReadCosts = permissions.includes("inventory.costs.read");
  const canCorrectStock = canManageParts;
  const [parts, setParts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [movements, setMovements] = useState([]);
  const [valuation, setValuation] = useState(null);
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [supplierError, setSupplierError] = useState("");
  const [valuationError, setValuationError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [partDialog, setPartDialog] = useState(null);
  const [supplierDialog, setSupplierDialog] = useState(false);
  const [supplierForm, setSupplierForm] = useState(emptySupplierForm);
  const [supplierFormError, setSupplierFormError] = useState("");
  const [supplierBusy, setSupplierBusy] = useState(false);
  const [movementDialog, setMovementDialog] = useState(null);
  const [partForm, setPartForm] = useState(() => buildPartForm(null));
  const [partError, setPartError] = useState("");
  const [partBusy, setPartBusy] = useState(false);
  const [movementForm, setMovementForm] = useState({
    partId: "",
    movementType: "received",
    quantity: "",
    direction: "decrease",
    reason: "",
  });
  const [movementError, setMovementError] = useState("");
  const [movementBusy, setMovementBusy] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchText.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const loadInventory = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setLoadError("");
    setHistoryError("");
    setSupplierError("");
    setValuationError("");

    const query = new URLSearchParams();
    if (search) query.set("search", search);
    const partsPath = `/api/inventory/parts${query.size ? `?${query.toString()}` : ""}`;
    const results = await Promise.allSettled([
      apiRequest(partsPath),
      apiRequest("/api/inventory/stock-movements?limit=24"),
      apiRequest("/api/inventory/suppliers"),
      canReadCosts ? apiRequest("/api/inventory/valuation") : Promise.resolve(null),
    ]);

    if (currentRequest !== requestId.current) return;
    const [partsResult, movementResult, supplierResult, valuationResult] = results;
    if (partsResult.status === "fulfilled") {
      setParts(partsResult.value.items ?? []);
    } else {
      setParts([]);
      setLoadError(partsResult.reason?.message || "Could not load spare parts.");
    }
    if (movementResult.status === "fulfilled") {
      setMovements(movementResult.value.items ?? []);
    } else {
      setMovements([]);
      setHistoryError(movementResult.reason?.message || "Could not load stock history.");
    }
    if (supplierResult.status === "fulfilled") {
      setSuppliers(supplierResult.value.items ?? []);
    } else {
      setSuppliers([]);
      setSupplierError(supplierResult.reason?.message || "Could not load suppliers.");
    }
    if (canReadCosts) {
      if (valuationResult.status === "fulfilled") {
        setValuation(valuationResult.value);
      } else {
        setValuation(null);
        setValuationError(valuationResult.reason?.message || "Could not load inventory valuation.");
      }
    } else {
      setValuation(null);
    }
    setLoading(false);
  }, [canReadCosts, search]);

  useEffect(() => {
    loadInventory();
  }, [loadInventory]);

  const supplierNames = useMemo(
    () => new Map(suppliers.map((supplier) => [supplier.supplier_id, supplier.name])),
    [suppliers],
  );
  const purchaseCosts = useMemo(
    () => new Map((valuation?.parts ?? []).map((part) => [part.part_id, part.purchase_price])),
    [valuation],
  );
  const lowStockParts = parts.filter(stockIsLow);
  const totalUnits = parts.reduce((total, part) => total + Number(part.available_quantity || 0), 0);

  function openNewPart() {
    setPartError("");
    setPartForm(buildPartForm(null));
    setPartDialog({ mode: "create", part: null });
  }

  async function handleSupplierSubmit(event) {
    event.preventDefault();
    if (supplierBusy) return;
    setSupplierFormError("");
    const payload = Object.fromEntries(
      Object.entries(supplierForm).map(([key, value]) => [key, value.trim() || null]),
    );
    if (!payload.name) {
      setSupplierFormError("Enter a supplier name.");
      return;
    }
    const scope = `${user.id}:supplier:create`;
    setSupplierBusy(true);
    try {
      const operationKey = await operationKeyFor(scope, payload);
      await apiRequest("/api/inventory/suppliers", {
        method: "POST",
        body: { ...payload, operationKey },
      });
      completeOperation(scope, operationKey);
      setSupplierDialog(false);
      setSupplierForm(emptySupplierForm());
      setSuccessMessage("Supplier added.");
      await loadInventory();
    } catch (error) {
      setSupplierFormError(error.message || "Could not save the supplier.");
    } finally {
      setSupplierBusy(false);
    }
  }

  function openEditPart(part) {
    setPartError("");
    setPartForm(buildPartForm(part, purchaseCosts.get(part.part_id)));
    setPartDialog({ mode: "edit", part });
  }

  function openMovement(part = null) {
    setMovementError("");
    setMovementForm({
      partId: part?.part_id ?? parts[0]?.part_id ?? "",
      movementType: "received",
      quantity: "",
      direction: "decrease",
      reason: "",
    });
    setMovementDialog(true);
  }

  async function handlePartSubmit(event) {
    event.preventDefault();
    if (partBusy) return;
    setPartError("");
    setSuccessMessage("");

    const compatibleVehicleModels = partForm.compatibleVehicleModels
      .split(",")
      .map((model) => model.trim())
      .filter(Boolean);
    const payload = {
      partNumber: partForm.partNumber.trim(),
      name: partForm.name.trim(),
      category: partForm.category.trim(),
      compatibleVehicleModels,
      supplierId: partForm.supplierId || null,
      sellingPrice: Number(partForm.sellingPrice),
      minimumStock: Number(partForm.minimumStock),
      ...(canReadCosts ? { purchasePrice: Number(partForm.purchasePrice) } : {}),
    };

    if (!payload.partNumber || !payload.name || !payload.category
      || !Number.isFinite(payload.sellingPrice) || payload.sellingPrice < 0
      || !Number.isInteger(payload.minimumStock) || payload.minimumStock < 0
      || (canReadCosts && (!Number.isFinite(payload.purchasePrice) || payload.purchasePrice < 0))) {
      setPartError("Enter a part number, name, category, non-negative prices and a whole-number stock threshold.");
      return;
    }

    setPartBusy(true);
    const editing = partDialog.mode === "edit";
    const scope = `${user.id}:part:${editing ? `update:${partDialog.part.part_id}` : "create"}`;
    try {
      const operationKey = await operationKeyFor(scope, payload);
      const path = editing
        ? `/api/inventory/parts/${partDialog.part.part_id}`
        : "/api/inventory/parts";
      await apiRequest(path, {
        method: editing ? "PATCH" : "POST",
        body: { ...payload, operationKey },
      });
      completeOperation(scope, operationKey);
      setPartDialog(null);
      setSuccessMessage(editing ? "Part details saved." : "Spare part added. Record initial stock to set its quantity.");
      await loadInventory();
    } catch (error) {
      setPartError(error.message || "Could not save the part.");
    } finally {
      setPartBusy(false);
    }
  }

  async function handleMovementSubmit(event) {
    event.preventDefault();
    if (movementBusy) return;
    setMovementError("");
    setSuccessMessage("");
    const quantity = Number(movementForm.quantity);
    if (!movementForm.partId || !Number.isInteger(quantity) || quantity <= 0 || !movementForm.reason.trim()) {
      setMovementError("Choose a part, enter a positive whole-number quantity and provide a reason.");
      return;
    }

    const payload = {
      partId: movementForm.partId,
      movementType: movementForm.movementType,
      reason: movementForm.reason.trim(),
      ...(movementForm.movementType === "correction"
        ? { quantityChange: movementForm.direction === "increase" ? quantity : -quantity }
        : { quantity }),
    };
    const scope = `${user.id}:stock-movement`;
    setMovementBusy(true);
    try {
      const operationKey = await operationKeyFor(scope, payload);
      await apiRequest("/api/inventory/stock-movements", {
        method: "POST",
        body: { ...payload, operationKey },
      });
      completeOperation(scope, operationKey);
      setMovementDialog(false);
      setSuccessMessage(`${movementLabels[movementForm.movementType]} recorded.`);
      await loadInventory();
    } catch (error) {
      const message = error.message || "Could not record the stock movement.";
      setMovementError(/insufficient stock|negative/i.test(message)
        ? `Insufficient stock: ${message}`
        : message);
    } finally {
      setMovementBusy(false);
    }
  }

  const movementOptions = [
    ["initial_stock", "Initial stock"],
    ["received", "Stock received"],
    ["separate_sale", "Separate part sale"],
    ["damaged", "Damaged stock"],
    ["returned", "Returned stock"],
    ...(canCorrectStock ? [["correction", "Manual correction"]] : []),
  ];

  return (
    <div className="space-y-7">
      <section className="flex flex-col justify-between gap-5 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">Parts control</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.035em] text-charcoal sm:text-4xl">Inventory</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">
            Track on-hand parts, stock changes and reorder levels from one place.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => openMovement()} disabled={parts.length === 0}>Record stock movement</Button>
          {canManageSuppliers ? <Button onClick={() => { setSupplierForm(emptySupplierForm()); setSupplierFormError(""); setSupplierDialog(true); }}>Add supplier</Button> : null}
          {canManageParts ? <Button onClick={openNewPart} variant="primary">Add spare part</Button> : null}
        </div>
      </section>

      {successMessage ? <Notice className="flex items-start justify-between gap-4" tone="success">
        <span>{successMessage}</span>
        <button aria-label="Dismiss message" className="font-semibold" onClick={() => setSuccessMessage("")} type="button">×</button>
      </Notice> : null}
      {loadError ? <Notice tone="error">{loadError} <button className="ml-2 font-semibold underline" onClick={loadInventory} type="button">Try again</button></Notice> : null}

      <section className={`grid gap-3 sm:grid-cols-2 ${canReadCosts ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>
        <InventoryMetric label="Active parts" value={loading ? "—" : parts.length} hint="Matching current search" />
        <InventoryMetric label="Low stock" value={loading ? "—" : lowStockParts.length} hint="At or below minimum threshold" accent={lowStockParts.length > 0} />
        <InventoryMetric label="Units on hand" value={loading ? "—" : totalUnits.toLocaleString()} hint="Across active matching parts" />
        {canReadCosts ? (
          <div className="rounded-2xl border border-charcoal bg-charcoal p-5 text-white shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/60">Inventory valuation</p>
            {valuationError ? <p className="mt-3 text-sm leading-5 text-red-200">{valuationError}</p>
              : !valuation ? <p className="mt-3 text-sm text-white/60">Loading valuation…</p>
                : valuation.parts?.length === 0 ? <p className="mt-3 text-sm text-white/60">No parts valued yet</p>
                  : <p className="mt-3 text-3xl font-semibold tracking-tight">{formatAmount(valuation.total_value)}</p>}
            <p className="mt-2 text-xs text-white/55">Based on Admin-only purchase costs</p>
          </div>
        ) : null}
      </section>

      <section className="overflow-hidden rounded-2xl border border-neutral-border bg-white shadow-sm shadow-charcoal/[0.02]">
        <div className="flex flex-col gap-4 border-b border-neutral-border p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <h2 className="text-base font-semibold text-charcoal">Spare parts</h2>
            <p className="mt-1 text-xs text-neutral-muted">Available quantity is updated by audited stock movements.</p>
          </div>
          <div className="relative w-full sm:max-w-sm">
            <span aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-muted">⌕</span>
            <input
              aria-label="Search parts by name or part number"
              className={`${inputClassName} pl-9`}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search name or part number"
              type="search"
              value={searchText}
            />
          </div>
        </div>

        {loading ? <div className="p-6"><Spinner label="Loading parts…" /></div>
          : parts.length === 0 ? (
            <div className="p-5 sm:p-7">
              <EmptyState
                action={canManageParts && !search ? <Button onClick={openNewPart} variant="primary">Add the first part</Button> : null}
                description={search ? "Try another name or part number." : "Add a part record to start tracking stock. No sample inventory is shown."}
                title={search ? "No matching parts" : "Inventory is empty"}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[840px] text-left">
                <thead className="bg-neutral-canvas/80 text-[11px] font-bold uppercase tracking-[0.12em] text-neutral-muted">
                  <tr>
                    <th className="px-5 py-3.5">Part</th>
                    <th className="px-4 py-3.5">Category / supplier</th>
                    <th className="px-4 py-3.5 text-right">On hand</th>
                    <th className="px-4 py-3.5 text-right">Selling price</th>
                    {canReadCosts ? <th className="px-4 py-3.5 text-right">Purchase cost</th> : null}
                    <th className="px-4 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-border/75">
                  {parts.map((part) => {
                    const low = stockIsLow(part);
                    return (
                      <tr className="transition hover:bg-neutral-canvas/35" key={part.part_id}>
                        <td className="px-5 py-4">
                          <p className="font-semibold text-charcoal">{part.name}</p>
                          <p className="mt-1 font-mono text-xs text-neutral-muted">{part.part_number}</p>
                          {part.compatible_vehicle_models?.length ? <p className="mt-1.5 max-w-xs truncate text-xs text-neutral-muted">{part.compatible_vehicle_models.join(", ")}</p> : null}
                        </td>
                        <td className="px-4 py-4">
                          <p className="text-sm text-charcoal">{part.category}</p>
                          <p className="mt-1 text-xs text-neutral-muted">{supplierNames.get(part.supplier_id) || "No supplier linked"}</p>
                        </td>
                        <td className="px-4 py-4 text-right">
                          <span className={`inline-flex min-w-12 justify-center rounded-lg px-2.5 py-1.5 text-sm font-bold tabular-nums ${low ? "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200" : "bg-neutral-canvas text-charcoal"}`}>
                            {Number(part.available_quantity).toLocaleString()}
                          </span>
                          <p className="mt-1 text-[11px] text-neutral-muted">Min. {part.minimum_stock}</p>
                          {low ? <p className="mt-1 text-[11px] font-semibold text-amber-800">Low stock</p> : null}
                        </td>
                        <td className="px-4 py-4 text-right text-sm tabular-nums text-charcoal">{formatAmount(part.selling_price)}</td>
                        {canReadCosts ? <td className="px-4 py-4 text-right text-sm tabular-nums text-charcoal">
                          {purchaseCosts.has(part.part_id) ? formatAmount(purchaseCosts.get(part.part_id)) : "—"}
                        </td> : null}
                        <td className="px-4 py-4 text-right">
                          <div className="inline-flex justify-end gap-1.5">
                            <Button className="min-h-9 px-3 py-2 text-xs" onClick={() => openMovement(part)}>Stock</Button>
                            {canManageParts ? <Button className="min-h-9 px-3 py-2 text-xs" onClick={() => openEditPart(part)}>Edit</Button> : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>

      <section className="rounded-2xl border border-neutral-border bg-white shadow-sm shadow-charcoal/[0.02]">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-neutral-border px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-charcoal">Recent stock activity</h2>
            <p className="mt-1 text-xs text-neutral-muted">Each entry records the actor, quantity, time and reason.</p>
          </div>
          <span className="text-xs font-medium text-neutral-muted">Latest 24 movements</span>
        </div>
        {historyError ? <div className="p-5"><Notice tone="error">{historyError}</Notice></div>
          : loading ? <div className="p-5"><Spinner label="Loading movements…" /></div>
            : movements.length === 0 ? <div className="px-5 py-8 text-center text-sm text-neutral-muted">Stock activity will appear here after the first movement.</div>
              : <div className="divide-y divide-neutral-border/70">
                {movements.map((movement) => (
                  <article className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between" key={movement.movement_id}>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-semibold text-charcoal">{movement.parts?.name || "Part"}</p>
                        <span className="rounded-full bg-neutral-canvas px-2.5 py-1 text-[11px] font-semibold text-neutral-muted">{movementLabels[movement.movement_type] || movement.movement_type}</span>
                      </div>
                      <p className="mt-1 text-xs text-neutral-muted">{movement.parts?.part_number || ""} · {movement.performed_by_name} · {formatDate(movement.created_at)}</p>
                      <p className="mt-1 text-xs text-neutral-muted">{movement.reason}</p>
                    </div>
                    <p className={`shrink-0 text-sm font-bold tabular-nums ${movement.quantity_change > 0 ? "text-emerald-700" : "text-charcoal"}`}>
                      {movement.quantity_change > 0 ? "+" : ""}{movement.quantity_change}
                    </p>
                  </article>
                ))}
              </div>}
        {supplierError ? <div className="border-t border-neutral-border p-4"><Notice tone="error">Supplier names could not be loaded: {supplierError}</Notice></div> : null}
      </section>

      {partDialog ? (
        <Modal
          description={partDialog.mode === "create" ? "New parts start with zero available stock. Record initial stock separately to keep the movement ledger complete." : "Update catalog details and purchase cost. Quantity changes must be recorded as stock movements."}
          onClose={() => !partBusy && setPartDialog(null)}
          size="max-w-3xl"
          title={partDialog.mode === "create" ? "Add spare part" : "Edit spare part"}
        >
          <form className="space-y-5" onSubmit={handlePartSubmit}>
            {partError ? <Notice tone="error">{partError}</Notice> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field htmlFor="part-name" label="Part name" required>
                <input autoFocus className={inputClassName} id="part-name" maxLength={160} onChange={(event) => setPartForm({ ...partForm, name: event.target.value })} required value={partForm.name} />
              </Field>
              <Field htmlFor="part-number" label="Part number / SKU" required>
                <input className={inputClassName} id="part-number" maxLength={80} onChange={(event) => setPartForm({ ...partForm, partNumber: event.target.value })} required value={partForm.partNumber} />
              </Field>
              <Field htmlFor="part-category" label="Category" required>
                <input className={inputClassName} id="part-category" maxLength={100} onChange={(event) => setPartForm({ ...partForm, category: event.target.value })} required value={partForm.category} />
              </Field>
              <Field htmlFor="part-models" hint="Separate multiple models with commas." label="Compatible vehicle models">
                <input className={inputClassName} id="part-models" onChange={(event) => setPartForm({ ...partForm, compatibleVehicleModels: event.target.value })} placeholder="Model A, Model B" value={partForm.compatibleVehicleModels} />
              </Field>
              <Field htmlFor="part-supplier" label="Supplier">
                <select className={inputClassName} id="part-supplier" onChange={(event) => setPartForm({ ...partForm, supplierId: event.target.value })} value={partForm.supplierId}>
                  <option value="">No supplier linked</option>
                  {suppliers.map((supplier) => <option key={supplier.supplier_id} value={supplier.supplier_id}>{supplier.name}</option>)}
                </select>
              </Field>
              <Field htmlFor="part-minimum" label="Minimum stock threshold" required>
                <input className={inputClassName} id="part-minimum" min="0" onChange={(event) => setPartForm({ ...partForm, minimumStock: event.target.value })} required type="number" value={partForm.minimumStock} />
              </Field>
              <Field htmlFor="part-selling-price" label="Selling price" required>
                <input className={inputClassName} id="part-selling-price" min="0" onChange={(event) => setPartForm({ ...partForm, sellingPrice: event.target.value })} required step="0.01" type="number" value={partForm.sellingPrice} />
              </Field>
              {canReadCosts ? <Field htmlFor="part-purchase-price" hint="Visible only to Admin users." label="Purchase cost" required>
                <input className={inputClassName} id="part-purchase-price" min="0" onChange={(event) => setPartForm({ ...partForm, purchasePrice: event.target.value })} required step="0.01" type="number" value={partForm.purchasePrice} />
              </Field> : null}
            </div>
            {canReadCosts && partDialog.mode === "edit" && !purchaseCosts.has(partDialog.part.part_id) ? <Notice tone="warning">No cost was returned for this part. Enter its current purchase cost to save the record.</Notice> : null}
            <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
              <Button disabled={partBusy} onClick={() => setPartDialog(null)}>Cancel</Button>
              <Button disabled={partBusy} type="submit" variant="primary">{partBusy ? <Spinner label="Saving…" /> : "Save part"}</Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {supplierDialog ? (
        <Modal
          description="Supplier contact details can be linked to spare parts. No supplier records are prefilled."
          onClose={() => !supplierBusy && setSupplierDialog(false)}
          size="max-w-2xl"
          title="Add supplier"
        >
          <form className="space-y-5" onSubmit={handleSupplierSubmit}>
            {supplierFormError ? <Notice tone="error">{supplierFormError}</Notice> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              {[["name", "Supplier name", true], ["contactName", "Contact name"], ["email", "Email"], ["phone", "Phone"], ["address", "Address"], ["notes", "Notes"]].map(([field, label, required]) => (
                <Field className={field === "address" || field === "notes" ? "sm:col-span-2" : ""} htmlFor={`supplier-${field}`} key={field} label={label} required={required}>
                  {field === "address" || field === "notes" ? (
                    <textarea className={`${inputClassName} min-h-20 resize-y`} id={`supplier-${field}`} maxLength={2000} onChange={(event) => setSupplierForm({ ...supplierForm, [field]: event.target.value })} required={required} value={supplierForm[field]} />
                  ) : (
                    <input className={inputClassName} id={`supplier-${field}`} maxLength={field === "name" ? 160 : 254} onChange={(event) => setSupplierForm({ ...supplierForm, [field]: event.target.value })} required={required} type={field === "email" ? "email" : "text"} value={supplierForm[field]} />
                  )}
                </Field>
              ))}
            </div>
            <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
              <Button disabled={supplierBusy} onClick={() => setSupplierDialog(false)}>Cancel</Button>
              <Button disabled={supplierBusy} type="submit" variant="primary">{supplierBusy ? <Spinner label="Saving…" /> : "Save supplier"}</Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {movementDialog ? (
        <Modal
          description="Stock changes and their reasons are written to the movement history together."
          onClose={() => !movementBusy && setMovementDialog(false)}
          title="Record stock movement"
        >
          <form className="space-y-4" onSubmit={handleMovementSubmit}>
            {movementError ? <Notice tone="error">{movementError}</Notice> : null}
            <Field htmlFor="movement-part" label="Part" required>
              <select className={inputClassName} id="movement-part" onChange={(event) => setMovementForm({ ...movementForm, partId: event.target.value })} required value={movementForm.partId}>
                <option value="">Select a part</option>
                {parts.map((part) => <option key={part.part_id} value={part.part_id}>{part.part_number} · {part.name} ({part.available_quantity} on hand)</option>)}
              </select>
            </Field>
            <Field htmlFor="movement-type" label="Movement type" required>
              <select className={inputClassName} id="movement-type" onChange={(event) => setMovementForm({ ...movementForm, movementType: event.target.value })} value={movementForm.movementType}>
                {movementOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            <div className={movementForm.movementType === "correction" ? "grid gap-4 sm:grid-cols-2" : ""}>
              {movementForm.movementType === "correction" ? <Field htmlFor="movement-direction" label="Correction direction" required>
                <select className={inputClassName} id="movement-direction" onChange={(event) => setMovementForm({ ...movementForm, direction: event.target.value })} value={movementForm.direction}>
                  <option value="decrease">Decrease stock</option>
                  <option value="increase">Increase stock</option>
                </select>
              </Field> : null}
              <Field htmlFor="movement-quantity" label="Quantity" required>
                <input autoFocus className={inputClassName} id="movement-quantity" min="1" onChange={(event) => setMovementForm({ ...movementForm, quantity: event.target.value })} required step="1" type="number" value={movementForm.quantity} />
              </Field>
            </div>
            {movementForm.movementType === "initial_stock" ? <Notice tone="info">Initial stock is accepted only before any other movement for this part.</Notice> : null}
            <Field htmlFor="movement-reason" label="Reason" required>
              <textarea className={`${inputClassName} min-h-24 resize-y`} id="movement-reason" maxLength={1000} onChange={(event) => setMovementForm({ ...movementForm, reason: event.target.value })} placeholder="Add a clear note for the movement history" required value={movementForm.reason} />
            </Field>
            <div className="flex flex-col-reverse justify-end gap-2 border-t border-neutral-border pt-4 sm:flex-row">
              <Button disabled={movementBusy} onClick={() => setMovementDialog(false)}>Cancel</Button>
              <Button disabled={movementBusy} type="submit" variant="primary">{movementBusy ? <Spinner label="Recording…" /> : "Record movement"}</Button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}

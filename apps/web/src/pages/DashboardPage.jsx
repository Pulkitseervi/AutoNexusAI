import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { apiRequest } from "../lib/api.js";
import { Button, EmptyState, Notice, Spinner, StatusBadge, formatDate } from "../components/ui.jsx";

const statusColors = { completed: "#C62828", pending: "#D99A18", cancelled: "#667085" };
const stockColors = { healthy: "#25282D", low: "#C62828", out: "#D99A18" };
const movementNames = {
  initial_stock: "Initial stock",
  received: "Stock received",
  separate_sale: "Part sale",
  damaged: "Damaged",
  returned: "Returned",
  correction: "Correction",
  service_use: "Service use",
  service_restore: "Service restored",
};

function number(value) {
  return new Intl.NumberFormat().format(Number(value) || 0);
}

function displayDay(value) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

function MetricCard({ label, value, detail, tone = "default", unavailable = false }) {
  const accent = tone === "red" ? "text-brand-red" : tone === "dark" ? "text-charcoal" : "text-charcoal";
  return (
    <article className="min-h-32 rounded-2xl border border-neutral-border bg-white p-5 shadow-sm shadow-charcoal/[0.025] sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <p className="max-w-40 text-xs font-semibold uppercase leading-5 tracking-[0.12em] text-neutral-muted">{label}</p>
        <span className={`mt-0.5 h-2.5 w-2.5 rounded-full ${tone === "red" ? "bg-brand-red" : tone === "dark" ? "bg-charcoal" : "bg-neutral-border"}`} />
      </div>
      <p className={`mt-4 text-3xl font-semibold tracking-[-0.035em] ${unavailable ? "text-neutral-muted" : accent}`}>{value}</p>
      {detail ? <p className="mt-2 text-xs leading-5 text-neutral-muted">{detail}</p> : null}
    </article>
  );
}

function Panel({ title, detail, children, className = "" }) {
  return (
    <section className={`min-w-0 rounded-2xl border border-neutral-border bg-white shadow-sm shadow-charcoal/[0.025] ${className}`}>
      <div className="border-b border-neutral-border px-5 py-4 sm:px-6">
        <h2 className="text-sm font-semibold text-charcoal">{title}</h2>
        {detail ? <p className="mt-1 text-xs leading-5 text-neutral-muted">{detail}</p> : null}
      </div>
      {children}
    </section>
  );
}

function ChartTooltip({ active, payload, label, valueLabel = "Records" }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-neutral-border bg-white px-3 py-2.5 shadow-lg">
      <p className="text-xs text-neutral-muted">{label}</p>
      <p className="mt-1 text-sm font-semibold text-charcoal">{number(payload[0].value)} {valueLabel.toLowerCase()}</p>
    </div>
  );
}

function ChartEmpty({ title, description }) {
  return <div className="px-5 py-8"><EmptyState title={title} description={description} /></div>;
}

function FinancialUnavailable() {
  return (
    <section aria-labelledby="financial-title" className="overflow-hidden rounded-2xl border border-charcoal bg-charcoal text-white">
      <div className="flex flex-col gap-3 border-b border-white/10 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-white/55">Admin only</p>
          <h2 className="mt-1 text-sm font-semibold" id="financial-title">Financial overview</h2>
        </div>
        <span className="w-fit rounded-full border border-white/15 px-2.5 py-1 text-[11px] font-medium text-white/65">Awaiting verified finance data</span>
      </div>
      <div className="grid gap-px bg-white/10 sm:grid-cols-3">
        {["Total revenue", "Total expenses", "Profit"].map((label) => (
          <div className="bg-charcoal px-5 py-5 sm:px-6" key={label}>
            <p className="text-xs font-medium text-white/55">{label}</p>
            <p className="mt-3 text-xl font-semibold text-white/55">Unavailable</p>
          </div>
        ))}
      </div>
      <p className="px-5 py-3 text-xs leading-5 text-white/55 sm:px-6">
        No auditable revenue or expense ledger is connected. Part selling prices and stock costs do not define completed sales or expenses, so profit is not estimated.
      </p>
    </section>
  );
}

export default function DashboardPage() {
  const { permissions, profile } = useAuth();
  const canViewFinancials = ["financial.revenue.read", "financial.expenses.read", "financial.profit.read"]
    .some((permission) => permissions.includes(permission));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await apiRequest("/api/analytics/dashboard"));
    } catch (loadError) {
      setError(loadError.message || "Could not load dashboard analytics.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const serviceStatusData = useMemo(() => data ? [
    { name: "Completed", value: data.services.completed, key: "completed" },
    { name: "Pending", value: data.services.pending, key: "pending" },
    { name: "Cancelled", value: data.services.cancelled, key: "cancelled" },
  ].filter((item) => item.value > 0) : [], [data]);
  const stockStatusData = useMemo(() => data ? [
    { name: "In stock", value: data.inventory.healthyStock, key: "healthy" },
    { name: "Low stock", value: data.inventory.lowStock, key: "low" },
    { name: "Out of stock", value: data.inventory.outOfStock, key: "out" },
  ].filter((item) => item.value > 0) : [], [data]);
  const isEmployee = permissions.includes("service_records.create") && !canViewFinancials;

  const adminMetrics = data ? [
    { label: "Total service records", value: number(data.services.total), detail: "All recorded statuses", tone: "dark" },
    { label: "Completed services", value: number(data.services.completed), detail: "Currently confirmed", tone: "red" },
    { label: "Pending services", value: number(data.services.pending), detail: "Draft service records" },
    { label: "Total customers", value: number(data.directory.customers), detail: "Customer records", tone: "dark" },
    { label: "Total vehicles", value: number(data.directory.vehicles), detail: "Registered vehicles" },
    { label: "Low stock parts", value: number(data.inventory.lowStock + data.inventory.outOfStock), detail: `${number(data.inventory.outOfStock)} out of stock`, tone: data.inventory.lowStock + data.inventory.outOfStock ? "red" : "default" },
  ] : [];
  const employeeMetrics = data ? [
    { label: "Service workload", value: number(data.services.total), detail: "All service records", tone: "dark" },
    { label: "Pending services", value: number(data.services.pending), detail: "Draft service records", tone: data.services.pending ? "red" : "default" },
    { label: "Completed services", value: number(data.services.completed), detail: "Currently confirmed" },
    { label: "Parts available", value: number(data.inventory.activeParts), detail: `${number(data.inventory.unitsOnHand)} total units on hand` },
    { label: "Low stock parts", value: number(data.inventory.lowStock + data.inventory.outOfStock), detail: `${number(data.inventory.outOfStock)} out of stock`, tone: data.inventory.lowStock + data.inventory.outOfStock ? "red" : "default" },
  ] : [];
  const metrics = isEmployee ? employeeMetrics : adminMetrics;

  return (
    <div className="space-y-7 sm:space-y-8">
      <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-red">Operations overview</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em] text-charcoal sm:text-4xl">Dashboard</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-muted">
            {profile?.displayName ? `Welcome back, ${profile.displayName}. ` : "Welcome back. "}Live service and inventory activity from your workspace.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {data ? <p className="text-xs text-neutral-muted">Updated {formatDate(data.generatedAt)}</p> : null}
          <Button disabled={loading} onClick={loadDashboard}>{loading ? <Spinner label="Updating" /> : "Refresh"}</Button>
        </div>
      </section>

      {error ? <Notice className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center" tone="error">
        <span>{error}</span><Button onClick={loadDashboard}>Try again</Button>
      </Notice> : null}

      {loading && !data ? (
        <div className="grid min-h-52 place-items-center rounded-2xl border border-neutral-border bg-white"><Spinner label="Loading your analytics" /></div>
      ) : data ? <>
        <section aria-label={isEmployee ? "Service and inventory workload" : "Business key performance indicators"} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {metrics.map((metric) => <MetricCard key={metric.label} {...metric} />)}
        </section>

        <section className="grid gap-5 xl:grid-cols-[1.45fr_0.85fr]">
          <Panel detail="New service records created each day over the last 14 days." title="Service activity">
            {data.services.activity.some((day) => day.count > 0) ? <div className="h-[280px] px-2 pb-3 pt-5 sm:px-4">
              <ResponsiveContainer height="100%" width="100%">
                <AreaChart data={data.services.activity} margin={{ top: 8, right: 10, bottom: 0, left: -18 }}>
                  <defs><linearGradient id="serviceFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#C62828" stopOpacity={0.2} /><stop offset="100%" stopColor="#C62828" stopOpacity={0.015} /></linearGradient></defs>
                  <CartesianGrid stroke="#e9ebee" strokeDasharray="3 3" vertical={false} />
                  <XAxis axisLine={false} dataKey="date" tick={{ fill: "#667085", fontSize: 11 }} tickFormatter={displayDay} tickLine={false} tickMargin={12} minTickGap={18} />
                  <YAxis allowDecimals={false} axisLine={false} tick={{ fill: "#667085", fontSize: 11 }} tickLine={false} width={36} />
                  <Tooltip content={<ChartTooltip />} />
                  <Area activeDot={{ r: 5, fill: "#C62828", stroke: "white", strokeWidth: 2 }} dataKey="count" fill="url(#serviceFill)" stroke="#C62828" strokeWidth={2.5} type="monotone" />
                </AreaChart>
              </ResponsiveContainer>
            </div> : <ChartEmpty description="Service activity will appear once records are created." title="No recent service activity" />}
          </Panel>

          <Panel detail="Current status of all service records." title="Service status">
            {serviceStatusData.length ? <div className="grid min-h-[280px] grid-cols-1 items-center px-4 py-4 sm:grid-cols-[1fr_0.8fr]">
              <div className="h-[220px] min-w-0">
                <ResponsiveContainer height="100%" width="100%">
                  <PieChart>
                    <Pie data={serviceStatusData} dataKey="value" innerRadius={58} outerRadius={88} paddingAngle={3} stroke="none">
                      {serviceStatusData.map((item) => <Cell fill={statusColors[item.key]} key={item.key} />)}
                    </Pie>
                    <Tooltip content={<ChartTooltip valueLabel="Services" />} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-3 pb-2">
                {[
                  ["Completed", data.services.completed, statusColors.completed],
                  ["Pending", data.services.pending, statusColors.pending],
                  ["Cancelled", data.services.cancelled, statusColors.cancelled],
                ].map(([label, value, color]) => <div className="flex items-center justify-between gap-3" key={label}>
                  <span className="flex items-center gap-2 text-xs text-neutral-muted"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />{label}</span>
                  <span className="text-sm font-semibold tabular-nums text-charcoal">{number(value)}</span>
                </div>)}
              </div>
            </div> : <ChartEmpty description="Status counts will appear after the first service record is added." title="No service records" />}
          </Panel>
        </section>

        <section className="grid gap-5 xl:grid-cols-2">
          <Panel detail={`${number(data.inventory.activeParts)} active part records · ${number(data.inventory.unitsOnHand)} units on hand`} title="Inventory stock overview">
            {stockStatusData.length ? <div className="grid min-h-[250px] grid-cols-1 items-center px-4 py-4 sm:grid-cols-[0.9fr_1fr]">
              <div className="h-[215px] min-w-0">
                <ResponsiveContainer height="100%" width="100%">
                  <PieChart>
                    <Pie data={stockStatusData} dataKey="value" innerRadius={58} outerRadius={86} paddingAngle={3} stroke="none">
                      {stockStatusData.map((item) => <Cell fill={stockColors[item.key]} key={item.key} />)}
                    </Pie>
                    <Tooltip content={<ChartTooltip valueLabel="Parts" />} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-3 pb-2">
                {[
                  ["In stock", data.inventory.healthyStock, stockColors.healthy],
                  ["Low stock", data.inventory.lowStock, stockColors.low],
                  ["Out of stock", data.inventory.outOfStock, stockColors.out],
                ].map(([label, value, color]) => <div className="flex items-center justify-between gap-3" key={label}>
                  <span className="flex items-center gap-2 text-xs text-neutral-muted"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />{label}</span>
                  <span className="text-sm font-semibold tabular-nums text-charcoal">{number(value)}</span>
                </div>)}
              </div>
            </div> : <ChartEmpty description="Add parts and record stock to see availability." title="No active inventory" />}
          </Panel>

          <Panel detail="Net service stock usage after recorded returns and service cancellations." title="Most used spare parts">
            {data.inventory.mostUsedParts.length ? <div className="h-[280px] px-3 pb-4 pt-5 sm:px-5">
              <ResponsiveContainer height="100%" width="100%">
                <BarChart data={data.inventory.mostUsedParts} layout="vertical" margin={{ top: 0, right: 18, bottom: 0, left: 4 }}>
                  <CartesianGrid stroke="#e9ebee" strokeDasharray="3 3" horizontal={false} />
                  <XAxis allowDecimals={false} axisLine={false} type="number" tick={{ fill: "#667085", fontSize: 11 }} tickLine={false} />
                  <YAxis axisLine={false} dataKey="name" type="category" tick={{ fill: "#667085", fontSize: 11 }} tickLine={false} width={110} />
                  <Tooltip content={<ChartTooltip valueLabel="Parts used" />} />
                  <Bar dataKey="quantityUsed" fill="#C62828" maxBarSize={22} radius={[0, 7, 7, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div> : <ChartEmpty description="Service part usage will appear after a service is confirmed." title="No parts used yet" />}
          </Panel>
        </section>

        <section className="grid gap-5 xl:grid-cols-2">
          <Panel detail="Latest service records available to your role." title="Recent service records">
            {data.services.recent.length ? <div className="divide-y divide-neutral-border">
              {data.services.recent.map((service) => <article className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 sm:px-6" key={service.service_id}>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-charcoal">{service.customer_name}</p>
                  <p className="mt-1 truncate text-xs text-neutral-muted">{[service.vehicle_make, service.vehicle_model].filter(Boolean).join(" ") || "Vehicle not specified"} · {formatDate(service.created_at)}</p>
                </div>
                <StatusBadge status={service.status} />
              </article>)}
            </div> : <div className="p-5"><EmptyState description="Service records will show here when created." title="No service records" /></div>}
          </Panel>

          <Panel detail="Most recent stock movements, including the recorded actor and reason." title="Recent inventory movements">
            {data.inventory.recentMovements.length ? <div className="divide-y divide-neutral-border">
              {data.inventory.recentMovements.map((movement) => <article className="flex items-start justify-between gap-4 px-5 py-4 sm:px-6" key={movement.movement_id}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-semibold text-charcoal">{movement.parts?.name || "Spare part"}</p>
                    <span className="rounded-full bg-neutral-canvas px-2 py-0.5 text-[10px] font-semibold text-neutral-muted">{movementNames[movement.movement_type] || movement.movement_type}</span>
                  </div>
                  <p className="mt-1 truncate text-xs text-neutral-muted">{movement.performed_by_name} · {formatDate(movement.created_at)}</p>
                  <p className="mt-1 truncate text-xs text-neutral-muted">{movement.reason}</p>
                </div>
                <span className={`shrink-0 pt-0.5 text-sm font-bold tabular-nums ${movement.quantity_change > 0 ? "text-emerald-700" : "text-charcoal"}`}>
                  {movement.quantity_change > 0 ? "+" : ""}{movement.quantity_change}
                </span>
              </article>)}
            </div> : <div className="p-5"><EmptyState description="Inventory activity will show after the first stock movement." title="No stock movements" /></div>}
          </Panel>
        </section>

        {canViewFinancials ? <FinancialUnavailable /> : null}
        <p className="text-right text-[11px] text-neutral-muted">Operational analytics only · Counts reflect current access-filtered records.</p>
      </> : null}
    </div>
  );
}

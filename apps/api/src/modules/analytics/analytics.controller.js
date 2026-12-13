import { sendDatabaseError } from "../databaseErrors.js";

const pageSize = 1000;
const serviceStatuses = ["draft", "confirmed", "cancelled"];

async function fetchAll(makeQuery) {
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await makeQuery().range(offset, offset + pageSize - 1);
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if ((data ?? []).length < pageSize) break;
  }
  return { data: rows, error: null };
}

function getDayKey(date) {
  return date.toISOString().slice(0, 10);
}

export async function getDashboardAnalytics(request, response) {
  const serviceCountQueries = [
    request.supabase.from("service_records").select("service_id", { count: "exact", head: true }),
    ...serviceStatuses.map((status) => request.supabase
      .from("service_records")
      .select("service_id", { count: "exact", head: true })
      .eq("status", status)),
  ];
  const directoryCountQueries = [
    request.supabase.from("customers").select("customer_id", { count: "exact", head: true }),
    request.supabase.from("vehicles").select("vehicle_id", { count: "exact", head: true }),
  ];
  const [serviceCountResults, directoryCountResults] = await Promise.all([
    Promise.all(serviceCountQueries),
    Promise.all(directoryCountQueries),
  ]);
  const countFailure = [...serviceCountResults, ...directoryCountResults].find((result) => result.error);
  if (countFailure) return sendDatabaseError(response, countFailure.error, "Could not load service analytics.");

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const firstDay = new Date(today);
  firstDay.setUTCDate(firstDay.getUTCDate() - 13);
  const activityRows = await fetchAll(() => request.supabase
    .from("service_records")
    .select("created_at")
    .gte("created_at", firstDay.toISOString())
    .order("created_at", { ascending: true })
    .order("service_id", { ascending: true }));
  if (activityRows.error) return sendDatabaseError(response, activityRows.error, "Could not load service activity.");

  const activityByDay = new Map();
  for (const row of activityRows.data) {
    const key = getDayKey(new Date(row.created_at));
    activityByDay.set(key, (activityByDay.get(key) ?? 0) + 1);
  }
  const activity = Array.from({ length: 14 }, (_, index) => {
    const date = new Date(firstDay);
    date.setUTCDate(firstDay.getUTCDate() + index);
    const key = getDayKey(date);
    return { date: key, count: activityByDay.get(key) ?? 0 };
  });

  const partsResult = await fetchAll(() => request.supabase
    .from("parts")
    .select("part_id, name, part_number, available_quantity, minimum_stock")
    .eq("is_active", true)
    .order("name", { ascending: true })
    .order("part_id", { ascending: true }));
  if (partsResult.error) return sendDatabaseError(response, partsResult.error, "Could not load inventory analytics.");

  const stockMovementRows = await fetchAll(() => request.supabase
    .from("stock_movements")
    .select("part_id, movement_type, quantity_change, parts!inner(name, part_number)")
    .in("movement_type", ["service_use", "service_restore"])
    .order("created_at", { ascending: true })
    .order("movement_id", { ascending: true }));
  if (stockMovementRows.error) return sendDatabaseError(response, stockMovementRows.error, "Could not load spare-part usage analytics.");

  const netUsedByPart = new Map();
  for (const movement of stockMovementRows.data) {
    const current = netUsedByPart.get(movement.part_id) ?? {
      partId: movement.part_id,
      name: movement.parts?.name ?? "Spare part",
      partNumber: movement.parts?.part_number ?? "",
      signedQuantity: 0,
    };
    current.signedQuantity += Number(movement.quantity_change);
    netUsedByPart.set(movement.part_id, current);
  }
  const mostUsedParts = [...netUsedByPart.values()]
    .map(({ signedQuantity, ...part }) => ({ ...part, quantityUsed: Math.max(0, -signedQuantity) }))
    .filter((part) => part.quantityUsed > 0)
    .sort((left, right) => right.quantityUsed - left.quantityUsed || left.name.localeCompare(right.name))
    .slice(0, 6);

  const recentServiceResult = await request.supabase
    .from("service_records")
    .select("service_id, customer_name, vehicle_make, vehicle_model, status, created_at")
    .order("created_at", { ascending: false })
    .limit(6);
  if (recentServiceResult.error) return sendDatabaseError(response, recentServiceResult.error, "Could not load recent service records.");

  const recentMovementResult = await request.supabase
    .from("stock_movements")
    .select("movement_id, part_id, movement_type, quantity_change, reason, performed_by_name, created_at, parts(name, part_number)")
    .order("created_at", { ascending: false })
    .limit(6);
  if (recentMovementResult.error) return sendDatabaseError(response, recentMovementResult.error, "Could not load recent inventory movements.");

  const parts = partsResult.data.map((part) => ({
    ...part,
    available_quantity: Number(part.available_quantity),
    minimum_stock: Number(part.minimum_stock),
  }));
  const inventory = parts.reduce((summary, part) => {
    summary.activeParts += 1;
    summary.unitsOnHand += part.available_quantity;
    if (part.available_quantity <= 0) summary.outOfStock += 1;
    else if (part.minimum_stock > 0 && part.available_quantity <= part.minimum_stock) summary.lowStock += 1;
    else summary.healthyStock += 1;
    return summary;
  }, { activeParts: 0, unitsOnHand: 0, lowStock: 0, outOfStock: 0, healthyStock: 0 });

  return response.json({
    generatedAt: new Date().toISOString(),
    rangeStart: firstDay.toISOString(),
    services: {
      total: serviceCountResults[0].count ?? 0,
      pending: serviceCountResults[1].count ?? 0,
      completed: serviceCountResults[2].count ?? 0,
      cancelled: serviceCountResults[3].count ?? 0,
      activity,
      recent: recentServiceResult.data ?? [],
    },
    inventory: {
      ...inventory,
      mostUsedParts,
      recentMovements: recentMovementResult.data ?? [],
    },
    directory: {
      customers: directoryCountResults[0].count ?? 0,
      vehicles: directoryCountResults[1].count ?? 0,
    },
  });
}

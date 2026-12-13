import { isUuid, parseRequiredText, sendDatabaseError } from "../databaseErrors.js";

const customerColumns = "customer_id, full_name, mobile_number, email, address, source_system, source_reference, created_at, updated_at";
const vehicleColumns = "vehicle_id, customer_id, registration_number, manufacturer, model_name, model_year, chassis_number, engine_number, vehicle_category, registration_date, source_system, source_reference, backfill_conflicts, created_at, updated_at";
const serviceHistoryColumns = "service_id, customer_id, vehicle_id, customer_name, customer_phone, vehicle_make, vehicle_model, vehicle_year, vehicle_registration, job_card_reference, source_system, source_reference, service_description, status, confirmed_at, cancelled_at, created_at, service_parts(part_id, quantity, parts(part_id, part_number, name))";
const defaultLimit = 50;
const maxLimit = 100;
const pageSize = 500;

function parsePaging(query) {
  const limitValue = Number.parseInt(query.limit, 10);
  const offsetValue = Number.parseInt(query.offset, 10);
  const limit = Number.isInteger(limitValue) ? Math.min(Math.max(limitValue, 1), maxLimit) : defaultLimit;
  const offset = Number.isInteger(offsetValue) ? Math.min(Math.max(offsetValue, 0), 10000) : 0;
  return { limit, offset };
}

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

function toServiceHistory(record) {
  const { service_parts: lines = [], ...service } = record;
  return {
    ...service,
    parts: lines.map((line) => ({
      part_id: line.part_id,
      quantity: line.quantity,
      part: line.parts ?? null,
    })),
  };
}

function historyQuery(supabase, field, id) {
  return () => supabase
    .from("service_records")
    .select(serviceHistoryColumns)
    .eq(field, id)
    .order("created_at", { ascending: false })
    .order("service_id", { ascending: false });
}

function optionalTextError(body, field, label, maxLength) {
  const value = body?.[field];
  if (value !== undefined && value !== null
    && (typeof value !== "string" || value.trim().length > maxLength)) {
    return `${label} must be text with at most ${maxLength} characters.`;
  }
  return null;
}

function sourceReferenceError(body) {
  const system = typeof body?.sourceSystem === "string" && body.sourceSystem.trim();
  const reference = typeof body?.sourceReference === "string" && body.sourceReference.trim();
  if (Boolean(system) !== Boolean(reference)) {
    return "Source system and source reference must be provided together.";
  }
  return null;
}

function normalizeRegistration(value) {
  return String(value ?? "").trim().toUpperCase().replace(/[\s-]+/g, "");
}

function isDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateCustomer(body) {
  return parseRequiredText(body?.fullName, "Customer name", 160)
    || parseRequiredText(body?.mobileNumber, "Mobile number", 80)
    || optionalTextError(body, "email", "Email", 254)
    || optionalTextError(body, "address", "Address", 2000)
    || optionalTextError(body, "sourceSystem", "Source system", 80)
    || optionalTextError(body, "sourceReference", "Source reference", 160)
    || sourceReferenceError(body);
}

function validateVehicle(body, allowUnresolvedLegacyFields = false) {
  if (allowUnresolvedLegacyFields) {
    const requiredProperties = ["manufacturer", "modelName", "modelYear", "vehicleCategory", "registrationDate"];
    const missingProperty = requiredProperties.find((property) => !Object.hasOwn(body ?? {}, property));
    if (missingProperty) return `Include ${missingProperty} when updating a vehicle.`;
  }
  const error = parseRequiredText(body?.customerId, "Customer ID", 36)
    || parseRequiredText(body?.registrationNumber, "Registration number", 80)
    || (allowUnresolvedLegacyFields
      ? optionalTextError(body, "manufacturer", "Manufacturer", 120)
        || optionalTextError(body, "modelName", "Model name", 120)
        || optionalTextError(body, "vehicleCategory", "Vehicle category", 100)
      : parseRequiredText(body?.manufacturer, "Manufacturer", 120)
        || parseRequiredText(body?.modelName, "Model name", 120)
        || parseRequiredText(body?.vehicleCategory, "Vehicle category", 100))
    || optionalTextError(body, "chassisNumber", "Chassis number", 120)
    || optionalTextError(body, "engineNumber", "Engine number", 120)
    || optionalTextError(body, "sourceSystem", "Source system", 80)
    || optionalTextError(body, "sourceReference", "Source reference", 160)
    || sourceReferenceError(body);
  if (error) return error;
  if (!isUuid(body.customerId)) return "Customer ID must be a valid UUID.";
  if (!normalizeRegistration(body.registrationNumber)) {
    return "Registration number must contain a character other than spaces or hyphens.";
  }
  if (body.modelYear !== null && body.modelYear !== undefined && body.modelYear !== ""
    && (!Number.isInteger(body.modelYear) || body.modelYear < 1886 || body.modelYear > 2200)) {
    return "Model year must be a whole number between 1886 and 2200.";
  }
  if (body.registrationDate && !isDateOnly(body.registrationDate)) {
    return "Registration date must be a valid date.";
  }
  if (!allowUnresolvedLegacyFields && !isDateOnly(body.registrationDate)) {
    return "Registration date must be a valid date.";
  }
  return null;
}

function customerRpcArguments(body, customerId) {
  return {
    p_customer_id: customerId,
    p_full_name: body.fullName.trim(),
    p_mobile_number: body.mobileNumber.trim(),
    p_email: body.email ?? null,
    p_address: body.address ?? null,
    p_source_system: body.sourceSystem ?? null,
    p_source_reference: body.sourceReference ?? null,
  };
}

function vehicleRpcArguments(body, vehicleId) {
  return {
    p_vehicle_id: vehicleId,
    p_customer_id: body.customerId,
    p_registration_number: body.registrationNumber.trim(),
    p_manufacturer: body.manufacturer?.trim() || null,
    p_model_name: body.modelName?.trim() || null,
    p_model_year: body.modelYear === "" || body.modelYear === undefined ? null : body.modelYear,
    p_chassis_number: body.chassisNumber ?? null,
    p_engine_number: body.engineNumber ?? null,
    p_vehicle_category: body.vehicleCategory?.trim() || null,
    p_registration_date: body.registrationDate || null,
    p_source_system: body.sourceSystem ?? null,
    p_source_reference: body.sourceReference ?? null,
  };
}

async function registrationConflict(request, registrationNumber, vehicleId = null) {
  const normalized = normalizeRegistration(registrationNumber);
  let query = request.supabase.from("vehicles")
    .select("vehicle_id")
    .eq("registration_normalized", normalized)
    .limit(1);
  if (vehicleId) query = query.neq("vehicle_id", vehicleId);
  const { data, error } = await query.maybeSingle();
  if (error) return { error };
  return { conflict: Boolean(data) };
}

function sendVehicleSaveError(response, error, fallbackMessage) {
  const duplicateDetails = `${error?.message ?? ""} ${error?.details ?? ""}`;
  if (error?.code === "23505" && duplicateDetails.includes("vehicles_registration_unique_idx")) {
    return response.status(409).json({ error: "A vehicle with this registration number already exists." });
  }
  return sendDatabaseError(response, error, fallbackMessage);
}

export async function listCustomers(request, response) {
  const search = typeof request.query.search === "string" ? request.query.search.trim() : "";
  if (search.length > 120) return response.status(400).json({ error: "Search text must be at most 120 characters." });
  const { limit, offset } = parsePaging(request.query);

  const makeQuery = (column, pattern) => {
    let query = request.supabase
      .from("customers")
      .select(customerColumns)
      .order("full_name", { ascending: true })
      .order("customer_id", { ascending: true })
      .range(column ? 0 : offset, offset + limit);
    if (column) query = query.ilike(column, pattern);
    return query;
  };

  let rows;
  if (search) {
    const digitSearch = search.replace(/\D/g, "");
    const searches = [makeQuery("full_name", `${search}%`)];
    if (digitSearch) searches.push(makeQuery("mobile_normalized", `${digitSearch}%`));
    const results = await Promise.all(searches);
    const failed = results.find((result) => result.error);
    if (failed) return sendDatabaseError(response, failed.error, "Could not search customers.");
    rows = [...new Map(results.flatMap((result) => result.data ?? []).map((item) => [item.customer_id, item])).values()]
      .sort((left, right) => left.full_name.localeCompare(right.full_name));
  } else {
    const { data, error } = await makeQuery(null);
    if (error) return sendDatabaseError(response, error, "Could not load customers.");
    rows = data ?? [];
  }

  const hasMore = rows.length > offset + limit;
  return response.json({
    items: search ? rows.slice(offset, offset + limit) : rows.slice(0, limit),
    hasMore: search ? hasMore : rows.length > limit,
  });
}

export async function getCustomer(request, response) {
  const { customerId } = request.params;
  if (!isUuid(customerId)) return response.status(400).json({ error: "Customer ID must be a valid UUID." });

  const [{ data: customer, error: customerError }, { data: vehicles, error: vehiclesError }, historyResult] = await Promise.all([
    request.supabase.from("customers").select(customerColumns).eq("customer_id", customerId).maybeSingle(),
    fetchAll(() => request.supabase.from("vehicles").select(vehicleColumns).eq("customer_id", customerId)
      .order("created_at", { ascending: false }).order("vehicle_id", { ascending: false })),
    fetchAll(historyQuery(request.supabase, "customer_id", customerId)),
  ]);
  if (customerError) return sendDatabaseError(response, customerError, "Could not load the customer profile.");
  if (!customer) return response.status(404).json({ error: "Customer was not found." });
  if (vehiclesError) return sendDatabaseError(response, vehiclesError, "Could not load the customer's vehicles.");
  if (historyResult.error) return sendDatabaseError(response, historyResult.error, "Could not load customer service history.");

  return response.json({
    item: customer,
    vehicles: vehicles ?? [],
    serviceHistory: historyResult.data.map(toServiceHistory),
  });
}

export async function createCustomer(request, response) {
  const validationError = validateCustomer(request.body);
  if (validationError) return response.status(400).json({ error: validationError });
  const { data, error } = await request.supabase.rpc("save_customer", customerRpcArguments(request.body, null));
  if (error) return sendDatabaseError(response, error, "Could not create the customer.");
  return response.status(201).json({ item: data });
}

export async function updateCustomer(request, response) {
  const { customerId } = request.params;
  if (!isUuid(customerId)) return response.status(400).json({ error: "Customer ID must be a valid UUID." });
  const validationError = validateCustomer(request.body);
  if (validationError) return response.status(400).json({ error: validationError });
  const { data, error } = await request.supabase.rpc("save_customer", customerRpcArguments(request.body, customerId));
  if (error) return sendDatabaseError(response, error, "Could not update the customer.");
  return response.json({ item: data });
}

export async function listVehicles(request, response) {
  const search = typeof request.query.search === "string" ? request.query.search.trim() : "";
  if (search.length > 120) return response.status(400).json({ error: "Search text must be at most 120 characters." });
  if (request.query.customerId && !isUuid(request.query.customerId)) {
    return response.status(400).json({ error: "Customer ID must be a valid UUID." });
  }
  const { limit, offset } = parsePaging(request.query);
  const makeQuery = (column, pattern) => {
    let query = request.supabase
      .from("vehicles")
      .select(`${vehicleColumns}, customers(customer_id, full_name, mobile_number)`)
      .order("registration_normalized", { ascending: true })
      .order("vehicle_id", { ascending: true })
      .range(column ? 0 : offset, offset + limit);
    if (request.query.customerId) query = query.eq("customer_id", request.query.customerId);
    if (column) query = query.ilike(column, pattern);
    return query;
  };

  let rows;
  if (search) {
    const registrationSearch = normalizeRegistration(search);
    const searches = [
      ...(registrationSearch ? [makeQuery("registration_normalized", `${registrationSearch}%`)] : []),
      makeQuery("manufacturer", `${search}%`),
      makeQuery("model_name", `${search}%`),
    ];
    const results = await Promise.all(searches);
    const failed = results.find((result) => result.error);
    if (failed) return sendDatabaseError(response, failed.error, "Could not search vehicles.");
    rows = [...new Map(results.flatMap((result) => result.data ?? []).map((item) => [item.vehicle_id, item])).values()]
      .sort((left, right) => left.registration_number.localeCompare(right.registration_number));
  } else {
    const { data, error } = await makeQuery(null);
    if (error) return sendDatabaseError(response, error, "Could not load vehicles.");
    rows = data ?? [];
  }
  return response.json({
    items: search ? rows.slice(offset, offset + limit) : rows.slice(0, limit),
    hasMore: search ? rows.length > offset + limit : rows.length > limit,
  });
}

export async function getVehicle(request, response) {
  const { vehicleId } = request.params;
  if (!isUuid(vehicleId)) return response.status(400).json({ error: "Vehicle ID must be a valid UUID." });

  const [{ data: vehicle, error: vehicleError }, historyResult] = await Promise.all([
    request.supabase.from("vehicles")
      .select(`${vehicleColumns}, customers(customer_id, full_name, mobile_number, email, address)`)
      .eq("vehicle_id", vehicleId).maybeSingle(),
    fetchAll(historyQuery(request.supabase, "vehicle_id", vehicleId)),
  ]);
  if (vehicleError) return sendDatabaseError(response, vehicleError, "Could not load the vehicle profile.");
  if (!vehicle) return response.status(404).json({ error: "Vehicle was not found." });
  if (historyResult.error) return sendDatabaseError(response, historyResult.error, "Could not load vehicle service history.");

  return response.json({ item: vehicle, serviceHistory: historyResult.data.map(toServiceHistory) });
}

export async function createVehicle(request, response) {
  const validationError = validateVehicle(request.body, false);
  if (validationError) return response.status(400).json({ error: validationError });
  const duplicate = await registrationConflict(request, request.body.registrationNumber);
  if (duplicate.error) return sendDatabaseError(response, duplicate.error, "Could not check vehicle registration.");
  if (duplicate.conflict) return response.status(409).json({ error: "A vehicle with this registration number already exists." });
  const { data, error } = await request.supabase.rpc("save_vehicle", vehicleRpcArguments(request.body, null));
  if (error) return sendVehicleSaveError(response, error, "Could not register the vehicle.");
  return response.status(201).json({ item: data });
}

export async function updateVehicle(request, response) {
  const { vehicleId } = request.params;
  if (!isUuid(vehicleId)) return response.status(400).json({ error: "Vehicle ID must be a valid UUID." });
  const validationError = validateVehicle(request.body, true);
  if (validationError) return response.status(400).json({ error: validationError });
  const duplicate = await registrationConflict(request, request.body.registrationNumber, vehicleId);
  if (duplicate.error) return sendDatabaseError(response, duplicate.error, "Could not check vehicle registration.");
  if (duplicate.conflict) return response.status(409).json({ error: "A vehicle with this registration number already exists." });
  const { data, error } = await request.supabase.rpc("save_vehicle", vehicleRpcArguments(request.body, vehicleId));
  if (error) return sendVehicleSaveError(response, error, "Could not update the vehicle.");
  return response.json({ item: data });
}

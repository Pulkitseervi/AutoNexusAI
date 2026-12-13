import { isUuid, parseRequiredText, sendDatabaseError } from "../databaseErrors.js";

function validateService(body, requireOperationKey = true, requireParts = false) {
  if (requireOperationKey && !isUuid(body?.operationKey)) {
    return "operationKey must be a UUID and must be reused when retrying the same request.";
  }
  const textError = parseRequiredText(body?.customerName, "Customer name", 160)
    || parseRequiredText(body?.vehicleModel, "Vehicle model", 120)
    || parseRequiredText(body?.serviceDescription, "Service description", 4000);
  if (textError) return textError;

  for (const [field, label, maxLength] of [
    ["customerPhone", "Customer phone", 50],
    ["vehicleMake", "Vehicle make", 120],
    ["vehicleRegistration", "Vehicle registration", 80],
  ]) {
    const value = body[field];
    if (value !== undefined && value !== null
      && (typeof value !== "string" || value.trim().length > maxLength)) {
      return `${label} must be text with at most ${maxLength} characters.`;
    }
  }

  if (body.vehicleYear !== null && body.vehicleYear !== undefined
    && (!Number.isInteger(body.vehicleYear) || body.vehicleYear < 1900 || body.vehicleYear > 2200)) {
    return "Vehicle year must be between 1900 and 2200.";
  }
  if (requireParts && body.parts === undefined) {
    return "parts is required when editing a service record.";
  }
  if (body.parts !== undefined && (!Array.isArray(body.parts) || body.parts.length > 100)) {
    return "parts must be a list of at most 100 entries.";
  }
  for (const item of body.parts ?? []) {
    if (!isUuid(item?.partId) || !Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2147483647) {
      return "Each service part requires a valid partId and positive whole-number quantity.";
    }
  }
  if (new Set((body.parts ?? []).map((item) => item.partId)).size !== (body.parts ?? []).length) {
    return "A part can appear only once in a service record.";
  }
  return null;
}

function serviceRpcArguments(body) {
  return {
    p_customer_name: body.customerName.trim(),
    p_customer_phone: body.customerPhone ?? null,
    p_vehicle_make: body.vehicleMake ?? null,
    p_vehicle_model: body.vehicleModel.trim(),
    p_vehicle_year: body.vehicleYear ?? null,
    p_vehicle_registration: body.vehicleRegistration ?? null,
    p_service_description: body.serviceDescription.trim(),
    p_parts: (body.parts ?? []).map(({ partId, quantity }) => ({ part_id: partId, quantity })),
  };
}

export async function listServices(request, response) {
  const { data: records, error: recordsError } = await request.supabase
    .from("service_records")
    .select("service_id, customer_name, customer_phone, vehicle_make, vehicle_model, vehicle_year, vehicle_registration, service_description, status, created_by, updated_by, cancellation_reason, confirmed_at, cancelled_at, created_at, updated_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (recordsError) return sendDatabaseError(response, recordsError, "Could not load service records.");

  const serviceIds = (records ?? []).map((record) => record.service_id);
  if (serviceIds.length === 0) return response.json({ items: [] });

  const { data: lines, error: linesError } = await request.supabase
    .from("service_parts")
    .select("service_id, part_id, quantity, parts(part_id, part_number, name, selling_price, available_quantity)")
    .in("service_id", serviceIds);
  if (linesError) return sendDatabaseError(response, linesError, "Could not load service parts.");

  const byService = new Map(serviceIds.map((serviceId) => [serviceId, []]));
  for (const line of lines ?? []) byService.get(line.service_id)?.push(line);
  return response.json({
    items: (records ?? []).map((record) => ({ ...record, parts: byService.get(record.service_id) ?? [] })),
  });
}

export async function createService(request, response) {
  const validationError = validateService(request.body);
  if (validationError) return response.status(400).json({ error: validationError });

  const { data, error } = await request.supabase.rpc("create_service_record", {
    p_operation_key: request.body.operationKey,
    ...serviceRpcArguments(request.body),
  });
  if (error) return sendDatabaseError(response, error, "Could not create the service record.");
  return response.status(201).json({ item: data });
}

export async function updateService(request, response) {
  if (!isUuid(request.params.serviceId)) {
    return response.status(400).json({ error: "Service ID must be a valid UUID." });
  }
  const validationError = validateService(request.body, true, true);
  if (validationError) return response.status(400).json({ error: validationError });

  const { data, error } = await request.supabase.rpc("update_service_record", {
    p_service_id: request.params.serviceId,
    p_operation_key: request.body.operationKey,
    ...serviceRpcArguments(request.body),
  });
  if (error) return sendDatabaseError(response, error, "Could not update the service record.");
  return response.json({ item: data });
}

export async function confirmService(request, response) {
  const { serviceId } = request.params;
  const { operationKey } = request.body ?? {};
  if (!isUuid(serviceId) || !isUuid(operationKey)) {
    return response.status(400).json({ error: "Service ID and operationKey must be valid UUIDs." });
  }

  const { data, error } = await request.supabase.rpc("confirm_service_record", {
    p_service_id: serviceId,
    p_operation_key: operationKey,
  });
  if (error) return sendDatabaseError(response, error, "Could not confirm the service record.");
  return response.json({ item: data });
}

export async function cancelService(request, response) {
  const { serviceId } = request.params;
  const { operationKey, reason } = request.body ?? {};
  if (!isUuid(serviceId) || !isUuid(operationKey)) {
    return response.status(400).json({ error: "Service ID and operationKey must be valid UUIDs." });
  }
  const reasonError = parseRequiredText(reason, "Cancellation reason", 1000);
  if (reasonError) return response.status(400).json({ error: reasonError });

  const { data, error } = await request.supabase.rpc("cancel_service_record", {
    p_service_id: serviceId,
    p_operation_key: operationKey,
    p_reason: reason.trim(),
  });
  if (error) return sendDatabaseError(response, error, "Could not cancel the service record.");
  return response.json({ item: data });
}

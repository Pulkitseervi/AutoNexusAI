import { isUuid, parseRequiredText, sendDatabaseError } from "../databaseErrors.js";

const partColumns = "part_id, part_number, name, category, compatible_vehicle_models, supplier_id, selling_price, available_quantity, minimum_stock, is_active, created_at, updated_at";
const supplierColumns = "supplier_id, name, contact_name, email, phone, address, notes, is_active, created_at, updated_at";

function validatePart(body) {
  const error = parseRequiredText(body?.partNumber, "Part number", 80)
    || parseRequiredText(body?.name, "Part name", 160)
    || parseRequiredText(body?.category, "Category", 100);
  if (error) return error;
  if (!Array.isArray(body.compatibleVehicleModels)
    || body.compatibleVehicleModels.length > 100
    || body.compatibleVehicleModels.some((model) => typeof model !== "string" || !model.trim())) {
    return "Compatible vehicle models must be a list of non-empty names.";
  }
  if (body.supplierId !== null && body.supplierId !== undefined && !isUuid(body.supplierId)) {
    return "Supplier ID must be a valid UUID or null.";
  }
  for (const [field, label] of [["sellingPrice", "Selling price"], ["purchasePrice", "Purchase price"]]) {
    const value = body[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 9999999999.99) {
      return `${label} must be a non-negative number.`;
    }
  }
  if (!Number.isInteger(body.minimumStock) || body.minimumStock < 0 || body.minimumStock > 2147483647) {
    return "Minimum stock must be a non-negative whole number.";
  }
  return null;
}

function partRpcArguments(body, partId) {
  return {
    p_part_id: partId,
    p_part_number: body.partNumber.trim(),
    p_name: body.name.trim(),
    p_category: body.category.trim(),
    p_compatible_vehicle_models: body.compatibleVehicleModels.map((model) => model.trim()),
    p_supplier_id: body.supplierId || null,
    p_selling_price: body.sellingPrice,
    p_minimum_stock: body.minimumStock,
    p_purchase_price: body.purchasePrice,
  };
}

function validateSupplier(body) {
  const error = parseRequiredText(body?.name, "Supplier name", 160);
  if (error) return error;
  for (const field of ["contactName", "email", "phone", "address", "notes"]) {
    if (body[field] !== undefined && body[field] !== null && typeof body[field] !== "string") {
      return `${field} must be text or null.`;
    }
  }
  return null;
}

function supplierRpcArguments(body, supplierId) {
  return {
    p_supplier_id: supplierId,
    p_name: body.name.trim(),
    p_contact_name: body.contactName ?? null,
    p_email: body.email ?? null,
    p_phone: body.phone ?? null,
    p_address: body.address ?? null,
    p_notes: body.notes ?? null,
    p_is_active: body.isActive ?? null,
  };
}

export async function listParts(request, response) {
  const search = typeof request.query.search === "string" ? request.query.search.trim() : "";
  const category = typeof request.query.category === "string" ? request.query.category.trim() : "";

  const makeQuery = (column) => {
    let query = request.supabase
      .from("parts")
      .select(partColumns)
      .eq("is_active", true)
      .order("name", { ascending: true });
    if (category) query = query.eq("category", category);
    if (search && column) query = query.ilike(column, `%${search}%`);
    return query;
  };

  if (search) {
    const [byName, byNumber] = await Promise.all([
      makeQuery("name"),
      makeQuery("part_number"),
    ]);
    if (byName.error) return sendDatabaseError(response, byName.error, "Could not load spare parts.");
    if (byNumber.error) return sendDatabaseError(response, byNumber.error, "Could not load spare parts.");
    const uniqueParts = new Map();
    for (const part of [...(byName.data ?? []), ...(byNumber.data ?? [])]) uniqueParts.set(part.part_id, part);
    return response.json({ items: [...uniqueParts.values()] });
  }

  const { data, error } = await makeQuery(null);
  if (error) return sendDatabaseError(response, error, "Could not load spare parts.");
  return response.json({ items: data ?? [] });
}

export async function createPart(request, response) {
  const validationError = validatePart(request.body);
  if (validationError) return response.status(400).json({ error: validationError });

  const { data, error } = await request.supabase.rpc("save_part", {
    ...partRpcArguments(request.body, null),
  });
  if (error) return sendDatabaseError(response, error, "Could not create the spare part.");
  return response.status(201).json({ item: data });
}

export async function updatePart(request, response) {
  if (!isUuid(request.params.partId)) {
    return response.status(400).json({ error: "Part ID must be a valid UUID." });
  }
  const validationError = validatePart(request.body);
  if (validationError) return response.status(400).json({ error: validationError });

  const { data, error } = await request.supabase.rpc("save_part", {
    ...partRpcArguments(request.body, request.params.partId),
  });
  if (error) return sendDatabaseError(response, error, "Could not update the spare part.");
  return response.json({ item: data });
}

export async function listSuppliers(request, response) {
  const { data, error } = await request.supabase
    .from("suppliers")
    .select(supplierColumns)
    .eq("is_active", true)
    .order("name", { ascending: true });
  if (error) return sendDatabaseError(response, error, "Could not load suppliers.");
  return response.json({ items: data ?? [] });
}

export async function createSupplier(request, response) {
  const validationError = validateSupplier(request.body);
  if (validationError) return response.status(400).json({ error: validationError });
  if (request.body.isActive !== undefined && typeof request.body.isActive !== "boolean") {
    return response.status(400).json({ error: "isActive must be a boolean." });
  }

  const { data, error } = await request.supabase.rpc("save_supplier", {
    ...supplierRpcArguments(request.body, null),
  });
  if (error) return sendDatabaseError(response, error, "Could not create the supplier.");
  return response.status(201).json({ item: data });
}

export async function updateSupplier(request, response) {
  if (!isUuid(request.params.supplierId)) {
    return response.status(400).json({ error: "Supplier ID must be a valid UUID." });
  }
  const validationError = validateSupplier(request.body);
  if (validationError) return response.status(400).json({ error: validationError });
  if (request.body.isActive !== undefined && typeof request.body.isActive !== "boolean") {
    return response.status(400).json({ error: "isActive must be a boolean." });
  }

  const { data, error } = await request.supabase.rpc("save_supplier", {
    ...supplierRpcArguments(request.body, request.params.supplierId),
  });
  if (error) return sendDatabaseError(response, error, "Could not update the supplier.");
  return response.json({ item: data });
}

export async function recordStockMovement(request, response) {
  const { partId, movementType, reason, operationKey } = request.body ?? {};
  if (!isUuid(partId) || !isUuid(operationKey)) {
    return response.status(400).json({ error: "Part ID and operation key must be valid UUIDs." });
  }
  const reasonError = parseRequiredText(reason, "Reason", 1000);
  if (reasonError) return response.status(400).json({ error: reasonError });

  const acceptedTypes = ["initial_stock", "received", "separate_sale", "damaged", "returned", "correction"];
  if (!acceptedTypes.includes(movementType)) {
    return response.status(400).json({ error: "Unsupported stock movement type." });
  }

  let quantityChange;
  if (movementType === "correction") {
    quantityChange = request.body.quantityChange;
    if (!Number.isInteger(quantityChange) || quantityChange === 0 || Math.abs(quantityChange) > 2147483647) {
      return response.status(400).json({ error: "A stock correction requires a non-zero signed quantityChange." });
    }
  } else {
    const quantity = request.body.quantity;
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 2147483647) {
      return response.status(400).json({ error: "Quantity must be a positive whole number." });
    }
    quantityChange = ["damaged", "separate_sale"].includes(movementType) ? -quantity : quantity;
  }

  const { data, error } = await request.supabase.rpc("record_stock_movement", {
    p_part_id: partId,
    p_movement_type: movementType,
    p_quantity_change: quantityChange,
    p_reason: reason.trim(),
    p_operation_key: operationKey,
  });
  if (error) return sendDatabaseError(response, error, "Could not record the stock movement.");
  return response.status(data?.replayed ? 200 : 201).json(data);
}

export async function listStockMovements(request, response) {
  if (request.query.partId && !isUuid(request.query.partId)) {
    return response.status(400).json({ error: "partId must be a valid UUID." });
  }

  const parsedLimit = Number.parseInt(request.query.limit, 10);
  const limit = Number.isInteger(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 200) : 100;
  const query = request.supabase
    .from("stock_movements")
    .select("movement_id, part_id, movement_type, quantity_change, reason, performed_by, performed_by_name, service_id, operation_key, created_at, parts(name, part_number)")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (request.query.partId) query.eq("part_id", request.query.partId);
  if (typeof request.query.movementType === "string") query.eq("movement_type", request.query.movementType);

  const { data, error } = await query;
  if (error) return sendDatabaseError(response, error, "Could not load stock movement history.");
  return response.json({ items: data ?? [] });
}

export async function getInventoryValuation(request, response) {
  const { data, error } = await request.supabase.rpc("get_inventory_valuation");
  if (error) return sendDatabaseError(response, error, "Could not load inventory valuation.");
  return response.json(data);
}

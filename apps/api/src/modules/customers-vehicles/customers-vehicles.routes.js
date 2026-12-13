import { Router } from "express";
import { requirePermission } from "../../middleware/requirePermission.js";
import {
  createCustomer,
  createVehicle,
  getCustomer,
  getVehicle,
  listCustomers,
  listVehicles,
  updateCustomer,
  updateVehicle,
} from "./customers-vehicles.controller.js";

export const customerRoutes = Router();
customerRoutes.get("/", requirePermission("customers.read"), listCustomers);
customerRoutes.post("/", requirePermission("customers.manage"), createCustomer);
customerRoutes.get("/:customerId", requirePermission("customers.read"), requirePermission("service_records.read"), getCustomer);
customerRoutes.patch("/:customerId", requirePermission("customers.manage"), updateCustomer);

export const vehicleRoutes = Router();
vehicleRoutes.get("/", requirePermission("vehicles.read"), listVehicles);
vehicleRoutes.post("/", requirePermission("vehicles.manage"), requirePermission("vehicles.read"), requirePermission("customers.read"), createVehicle);
vehicleRoutes.get("/:vehicleId", requirePermission("vehicles.read"), requirePermission("service_records.read"), getVehicle);
vehicleRoutes.patch("/:vehicleId", requirePermission("vehicles.manage"), requirePermission("vehicles.read"), requirePermission("customers.read"), updateVehicle);

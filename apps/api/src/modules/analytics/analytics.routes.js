import { Router } from "express";
import { requirePermission } from "../../middleware/requirePermission.js";
import { getDashboardAnalytics } from "./analytics.controller.js";

const router = Router();

router.get(
  "/dashboard",
  requirePermission("service_records.read"),
  requirePermission("inventory.parts.read"),
  requirePermission("inventory.stock.read"),
  requirePermission("customers.read"),
  requirePermission("vehicles.read"),
  getDashboardAnalytics,
);

export default router;

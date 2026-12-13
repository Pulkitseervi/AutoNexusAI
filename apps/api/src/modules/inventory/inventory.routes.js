import { Router } from "express";
import { requirePermission } from "../../middleware/requirePermission.js";
import {
  createPart,
  createSupplier,
  getInventoryValuation,
  listParts,
  listStockMovements,
  listSuppliers,
  recordStockMovement,
  updatePart,
  updateSupplier,
} from "./inventory.controller.js";

const router = Router();

router.get("/parts", requirePermission("inventory.parts.read"), listParts);
router.post("/parts", requirePermission("inventory.parts.manage"), createPart);
router.patch("/parts/:partId", requirePermission("inventory.parts.manage"), updatePart);

router.get("/suppliers", requirePermission("inventory.suppliers.read"), listSuppliers);
router.post("/suppliers", requirePermission("inventory.suppliers.manage"), createSupplier);
router.patch("/suppliers/:supplierId", requirePermission("inventory.suppliers.manage"), updateSupplier);

router.get("/stock-movements", requirePermission("inventory.stock.read"), listStockMovements);
router.post("/stock-movements", requirePermission("inventory.stock.move"), recordStockMovement);
router.get("/valuation", requirePermission("inventory.valuation.read"), getInventoryValuation);

export default router;

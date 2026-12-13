import { Router } from "express";
import { requirePermission } from "../../middleware/requirePermission.js";
import {
  cancelService,
  confirmService,
  createService,
  listServices,
  updateService,
} from "./services.controller.js";

const router = Router();

router.get("/", requirePermission("service_records.read"), listServices);
router.post("/", requirePermission("service_records.create"), createService);
router.patch("/:serviceId", requirePermission("service_records.update"), updateService);
router.post("/:serviceId/confirm", requirePermission("service_records.update"), confirmService);
router.post("/:serviceId/cancel", requirePermission("service_records.update"), cancelService);

export default router;

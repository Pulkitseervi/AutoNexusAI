import { Router } from "express";
import { requireAuth } from "../../middleware/requireAuth.js";
import { getCurrentIdentity } from "./auth.controller.js";

const router = Router();

router.get("/me", requireAuth, getCurrentIdentity);

export default router;

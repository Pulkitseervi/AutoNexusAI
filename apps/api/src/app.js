import express from "express";
import { API_HEALTH_ENDPOINT } from "@autonexus/shared";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFoundHandler } from "./middleware/notFound.js";
import { requireAuth } from "./middleware/requireAuth.js";
import analyticsRoutes from "./modules/analytics/analytics.routes.js";
import authRoutes from "./modules/auth/auth.routes.js";
import { customerRoutes, vehicleRoutes } from "./modules/customers-vehicles/customers-vehicles.routes.js";
import healthRoutes from "./modules/health/health.routes.js";
import inventoryRoutes from "./modules/inventory/inventory.routes.js";
import financialRoutes from "./modules/financial/financial.routes.js";
import serviceRoutes from "./modules/services/services.routes.js";

const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use(API_HEALTH_ENDPOINT, healthRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/analytics", requireAuth, analyticsRoutes);
app.use("/api/customers", requireAuth, customerRoutes);
app.use("/api/vehicles", requireAuth, vehicleRoutes);
app.use("/api/inventory", requireAuth, inventoryRoutes);
app.use("/api/services", requireAuth, serviceRoutes);
app.use("/api/financial", requireAuth, financialRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

export default app;

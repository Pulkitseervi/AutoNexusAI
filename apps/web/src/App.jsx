import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AuthProvider } from "./features/auth/AuthProvider.jsx";
import ProtectedRoute from "./features/auth/ProtectedRoute.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import WorkspaceLayout from "./components/WorkspaceLayout.jsx";
import { LoadingState } from "./components/ui.jsx";

const DashboardPage = lazy(() => import("./pages/DashboardPage.jsx"));
const InventoryPage = lazy(() => import("./pages/InventoryPage.jsx"));
const ServicesPage = lazy(() => import("./pages/ServicesPage.jsx"));
const CustomersPage = lazy(() => import("./pages/CustomersPage.jsx"));
const CustomerDetailsPage = lazy(() => import("./pages/CustomerDetailsPage.jsx"));
const VehiclesPage = lazy(() => import("./pages/VehiclesPage.jsx"));
const VehicleDetailsPage = lazy(() => import("./pages/VehicleDetailsPage.jsx"));
const FinancialPage = lazy(() => import("./pages/FinancialPage.jsx"));
const DocumentScannerPage = lazy(() => import("./pages/DocumentScannerPage.jsx"));

function PageLoading() {
  return <div className="mx-auto max-w-5xl"><LoadingState label="Loading workspace" /></div>;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<ProtectedRoute />}>
            <Route element={<WorkspaceLayout />}>
              <Route index element={<Suspense fallback={<PageLoading />}><DashboardPage /></Suspense>} />
              <Route path="/dashboard" element={<Suspense fallback={<PageLoading />}><DashboardPage /></Suspense>} />
              <Route path="/inventory" element={<Suspense fallback={<PageLoading />}><InventoryPage /></Suspense>} />
              <Route path="/services" element={<Suspense fallback={<PageLoading />}><ServicesPage /></Suspense>} />
              <Route path="/customers" element={<Suspense fallback={<PageLoading />}><CustomersPage /></Suspense>} />
              <Route path="/customers/:customerId" element={<Suspense fallback={<PageLoading />}><CustomerDetailsPage /></Suspense>} />
              <Route path="/vehicles" element={<Suspense fallback={<PageLoading />}><VehiclesPage /></Suspense>} />
              <Route path="/vehicles/:vehicleId" element={<Suspense fallback={<PageLoading />}><VehicleDetailsPage /></Suspense>} />
              <Route path="/financials" element={<Suspense fallback={<PageLoading />}><FinancialPage /></Suspense>} />
              <Route path="/document-scanner" element={<Suspense fallback={<PageLoading />}><DocumentScannerPage /></Suspense>} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

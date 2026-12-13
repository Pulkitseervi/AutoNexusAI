import { Navigate, Outlet, useLocation } from "react-router";
import { useAuth } from "./AuthProvider.jsx";

export default function ProtectedRoute() {
  const { user, profile, isLoading, error, signOut } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-neutral-canvas px-6 text-charcoal">
        <p className="text-sm font-medium text-neutral-muted">Checking your session…</p>
      </main>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (error || !profile) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-neutral-canvas px-6 text-charcoal">
        <section className="w-full max-w-md rounded-2xl border border-neutral-border bg-white p-8 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-red">
            Access unavailable
          </p>
          <h1 className="mt-3 text-2xl font-semibold">Your account is not ready</h1>
          <p className="mt-3 text-sm leading-6 text-neutral-muted">
            {error || "An administrator must provision this account before it can access the application."}
          </p>
          <button
            className="mt-6 rounded-lg bg-charcoal px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-charcoal/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
            onClick={() => signOut()}
            type="button"
          >
            Sign out
          </button>
        </section>
      </main>
    );
  }

  return <Outlet />;
}

import { useEffect, useState } from "react";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { getApiHealth } from "../lib/api.js";

const initialStatus = {
  state: "checking",
  supabaseConfigured: false,
};

function StatusDot({ state }) {
  const color =
    state === "connected"
      ? "bg-emerald-600"
      : state === "unavailable"
        ? "bg-rose-600"
        : "bg-amber-500";

  return <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${color}`} />;
}

export default function FoundationPage() {
  const { user, profile, signOut } = useAuth();
  const [apiStatus, setApiStatus] = useState(initialStatus);
  const [signOutError, setSignOutError] = useState("");

  useEffect(() => {
    let isActive = true;

    getApiHealth()
      .then((health) => {
        if (isActive) {
          setApiStatus({
            state: health.status === "ok" ? "connected" : "unavailable",
            supabaseConfigured: Boolean(health.supabaseConfigured),
          });
        }
      })
      .catch(() => {
        if (isActive) {
          setApiStatus({ state: "unavailable", supabaseConfigured: false });
        }
      });

    return () => {
      isActive = false;
    };
  }, []);

  const apiLabel = {
    checking: "Checking API",
    connected: "API connected",
    unavailable: "API unavailable",
  }[apiStatus.state];

  async function handleSignOut() {
    setSignOutError("");
    try {
      await signOut();
    } catch {
      setSignOutError("Could not complete sign out. Please try again.");
    }
  }

  return (
    <main className="min-h-screen bg-neutral-canvas px-5 py-8 text-charcoal sm:px-8 sm:py-12">
      <div className="mx-auto max-w-5xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-border pb-5">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-red text-sm font-bold tracking-tight text-white">
              AN
            </div>
            <div>
              <p className="font-semibold tracking-tight">AutoNexus AI</p>
              <p className="text-xs text-neutral-muted">Automotive business intelligence</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-medium">{profile?.displayName || user?.email}</p>
              <p className="text-xs text-neutral-muted">{profile?.role?.name}</p>
            </div>
            <button
              className="rounded-lg border border-neutral-border bg-white px-3.5 py-2 text-sm font-semibold text-charcoal transition hover:border-brand-red/50 hover:text-brand-red focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
              onClick={handleSignOut}
              type="button"
            >
              Sign out
            </button>
          </div>
        </header>

        <section className="grid gap-10 py-16 md:grid-cols-[1.25fr_0.75fr] md:items-center md:py-24">
          <div>
            <p className="mb-5 text-xs font-semibold uppercase tracking-[0.22em] text-brand-red">
              Account foundation
            </p>
            <h1 className="max-w-2xl text-4xl font-semibold leading-tight tracking-[-0.04em] text-charcoal sm:text-5xl">
              Your secure AutoNexus workspace is ready.
            </h1>
            <p className="mt-6 max-w-xl text-base leading-7 text-neutral-muted sm:text-lg">
              You are signed in as {profile?.role?.name}. Business workflows will be
              added after the foundation is reviewed.
            </p>
            {signOutError ? (
              <p className="mt-4 text-sm font-medium text-brand-red" role="alert">
                {signOutError}
              </p>
            ) : null}
          </div>

          <section
            aria-labelledby="connection-title"
            className="rounded-2xl border border-neutral-border bg-white p-6 shadow-sm"
          >
            <div className="mb-6">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-neutral-muted">
                Local environment
              </p>
              <h2 id="connection-title" className="mt-2 text-lg font-semibold text-charcoal">
                Connection status
              </h2>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-4 rounded-xl bg-neutral-canvas px-4 py-3.5">
                <span className="text-sm text-charcoal">Express API</span>
                <span className="flex items-center gap-2 text-sm font-medium text-charcoal">
                  <StatusDot state={apiStatus.state} />
                  {apiLabel}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 rounded-xl bg-neutral-canvas px-4 py-3.5">
                <span className="text-sm text-charcoal">Supabase client</span>
                <span className="text-right text-sm font-medium text-neutral-muted">
                  {apiStatus.state === "connected"
                    ? apiStatus.supabaseConfigured
                      ? "Settings present"
                      : "Not configured"
                    : "Waiting for API"}
                </span>
              </div>
            </div>

            <p className="mt-5 text-xs leading-5 text-neutral-muted">
              This status confirms server settings only; no database query is made here.
            </p>
          </section>
        </section>
      </div>
    </main>
  );
}

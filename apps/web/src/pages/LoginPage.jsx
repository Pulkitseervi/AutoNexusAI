import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { useAuth } from "../features/auth/AuthProvider.jsx";

export default function LoginPage() {
  const { user, isLoading, isSupabaseConfigured, signIn } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const requestedDestination = location.state?.from?.pathname;
  const destination =
    requestedDestination?.startsWith("/") && !requestedDestination.startsWith("//")
      ? requestedDestination
      : "/";

  useEffect(() => {
    if (user && !isLoading) {
      navigate(destination, { replace: true });
    }
  }, [destination, isLoading, navigate, user]);

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-neutral-canvas px-6 text-charcoal">
        <p className="text-sm font-medium text-neutral-muted">Restoring your session…</p>
      </main>
    );
  }

  if (user) {
    return <Navigate to={destination} replace />;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setIsSubmitting(true);

    try {
      await signIn(email, password);
      navigate(destination, { replace: true });
    } catch {
      setError("Sign in failed. Check your details or contact your administrator.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-neutral-canvas p-4 text-charcoal sm:p-8">
      <div className="mx-auto grid min-h-[calc(100vh-2rem)] max-w-6xl overflow-hidden rounded-3xl border border-neutral-border bg-white shadow-xl shadow-charcoal/10 sm:min-h-[calc(100vh-4rem)] md:grid-cols-[1fr_0.9fr]">
        <section className="flex items-center justify-center px-6 py-12 sm:px-12 lg:px-16">
          <div className="w-full max-w-md">
            <div className="mb-10 flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-red text-sm font-bold tracking-tight text-white">
                AN
              </div>
              <div>
                <p className="font-semibold tracking-tight">AutoNexus AI</p>
                <p className="text-xs text-neutral-muted">Service-centre intelligence</p>
              </div>
            </div>

            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-red">
              Secure workspace
            </p>
            <h1 className="mt-3 text-3xl font-semibold tracking-tight text-charcoal sm:text-4xl">
              Welcome back
            </h1>
            <p className="mt-3 text-sm leading-6 text-neutral-muted">
              Sign in with the account provided by your AutoNexus administrator.
            </p>

            {!isSupabaseConfigured ? (
              <div className="mt-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900" role="status">
                Supabase Auth is not configured. Add `VITE_SUPABASE_URL` and
                `VITE_SUPABASE_PUBLISHABLE_KEY` to the local environment file.
              </div>
            ) : null}

            {error ? (
              <div className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
                {error}
              </div>
            ) : null}

            <form className="mt-8 space-y-5" onSubmit={handleSubmit}>
              <div>
                <label className="mb-2 block text-sm font-medium text-charcoal" htmlFor="email">
                  Email address
                </label>
                <input
                  autoComplete="username"
                  className="w-full rounded-xl border border-neutral-border bg-white px-4 py-3 text-sm text-charcoal outline-none transition placeholder:text-neutral-muted/70 focus:border-brand-red focus:ring-4 focus:ring-brand-red/10"
                  id="email"
                  name="email"
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@business.com"
                  required
                  type="email"
                  value={email}
                />
              </div>

              <div>
                <label className="mb-2 block text-sm font-medium text-charcoal" htmlFor="password">
                  Password
                </label>
                <input
                  autoComplete="current-password"
                  className="w-full rounded-xl border border-neutral-border bg-white px-4 py-3 text-sm text-charcoal outline-none transition placeholder:text-neutral-muted/70 focus:border-brand-red focus:ring-4 focus:ring-brand-red/10"
                  id="password"
                  name="password"
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  required
                  type="password"
                  value={password}
                />
              </div>

              <button
                className="w-full rounded-xl bg-brand-red px-4 py-3 text-sm font-semibold text-white shadow-sm shadow-brand-red/20 transition hover:bg-brand-red/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-charcoal disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!isSupabaseConfigured || isSubmitting}
                type="submit"
              >
                {isSubmitting ? "Signing in…" : "Sign in"}
              </button>
            </form>

            <p className="mt-7 text-center text-xs leading-5 text-neutral-muted">
              Employee access is invitation-only. Contact your administrator if you need an account.
            </p>
          </div>
        </section>

        <aside className="relative hidden flex-col justify-between overflow-hidden bg-charcoal p-10 text-white md:flex lg:p-14">
          <div aria-hidden="true" className="absolute -right-24 -top-24 h-80 w-80 rounded-full border-[3rem] border-white/5" />
          <div aria-hidden="true" className="absolute -bottom-32 -left-20 h-72 w-72 rounded-full bg-brand-red/90" />
          <div className="relative z-10">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/80">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-brand-red" />
              Independent automotive intelligence
            </span>
          </div>
          <div className="relative z-10 max-w-md py-12">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-red-200">
              Clarity for every service operation
            </p>
            <p className="mt-4 text-3xl font-semibold leading-tight tracking-tight lg:text-4xl">
              A secure foundation for better business decisions.
            </p>
            <p className="mt-5 text-sm leading-6 text-white/65">
              Access is based on your assigned role and permissions. Financial information is
              restricted to authorized administrators.
            </p>
          </div>
          <div className="relative z-10 border-t border-white/15 pt-5 text-xs text-white/50">
            AutoNexus AI · Two-wheeler service centres
          </div>
        </aside>
      </div>
    </main>
  );
}

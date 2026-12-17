import { NavLink, Outlet } from "react-router";
import { useState } from "react";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { Button, Notice } from "./ui.jsx";

const navigation = [
  { to: "/", label: "Dashboard", marker: "D", end: true },
  { to: "/inventory", label: "Inventory", marker: "I" },
  { to: "/services", label: "Services", marker: "S" },
  { to: "/customers", label: "Customers", marker: "C" },
  { to: "/vehicles", label: "Vehicles", marker: "V" },
  { to: "/document-scanner", label: "Document Scanner", marker: "AI", permissions: ["financial.upload.create"] },
  { to: "/financials", label: "Financials", marker: "F", permissions: ["financial.revenue.read", "financial.reports.admin"] },
  { label: "Employees", marker: "E", comingSoon: true },
  { label: "Reports", marker: "R", comingSoon: true },
  { label: "Settings", marker: "⚙", comingSoon: true },
];

function NavigationEntry({ item, compact = false }) {
  const baseClass = `inline-flex min-h-10 items-center gap-3 rounded-xl px-3 text-sm font-medium transition ${compact ? "shrink-0" : "w-full"}`;
  if (item.comingSoon) {
    return (
      <div aria-disabled="true" className={`${baseClass} cursor-not-allowed text-neutral-muted/70`} title={`${item.label} is not available yet`}>
        <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-neutral-canvas text-[10px] font-bold">{item.marker}</span>
        <span className="flex-1 text-left">{item.label}</span>
        {!compact ? <span className="rounded-full bg-neutral-canvas px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider">Soon</span> : null}
      </div>
    );
  }
  return (
    <NavLink
      className={({ isActive }) => `${baseClass} ${isActive ? "bg-brand-red/8 text-brand-red" : "text-neutral-muted hover:bg-neutral-canvas hover:text-charcoal"}`}
      end={item.end}
      to={item.to}
    >
      {({ isActive }) => <>
        <span aria-hidden="true" className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[10px] font-bold ${isActive ? "bg-brand-red text-white" : "bg-neutral-canvas text-neutral-muted"}`}>{item.marker}</span>
        <span>{item.label}</span>
      </>}
    </NavLink>
  );
}

export default function WorkspaceLayout() {
  const { user, profile, permissions, signOut } = useAuth();
  const [signOutError, setSignOutError] = useState("");
  const [isSigningOut, setIsSigningOut] = useState(false);

  async function handleSignOut() {
    setSignOutError("");
    setIsSigningOut(true);
    try {
      await signOut();
    } catch {
      setSignOutError("Could not complete sign out. Please try again.");
    } finally {
      setIsSigningOut(false);
    }
  }

  return (
    <div className="min-h-screen bg-neutral-canvas text-charcoal">
      <header className="sticky top-0 z-30 border-b border-neutral-border bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-[72px] max-w-[1600px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-red text-xs font-bold tracking-tight text-white">AN</div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight">AutoNexus AI</p>
              <p className="hidden text-[11px] text-neutral-muted sm:block">Service-centre intelligence</p>
            </div>
          </div>

          <div className="ml-auto flex items-center gap-3 sm:gap-4">
            <div className="hidden text-right sm:block">
              <p className="max-w-48 truncate text-xs font-semibold text-charcoal">{profile?.displayName || user?.email}</p>
              <p className="text-[10px] uppercase tracking-wider text-neutral-muted">{profile?.role?.name}</p>
            </div>
            <Button className="min-h-9 px-3 py-2 text-xs" disabled={isSigningOut} onClick={handleSignOut}>
              {isSigningOut ? "Signing out…" : "Sign out"}
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex min-h-[calc(100vh-72px)] max-w-[1600px]">
        <aside className="sticky top-[72px] hidden h-[calc(100vh-72px)] w-64 shrink-0 flex-col border-r border-neutral-border bg-white px-4 py-6 lg:flex">
          <p className="mb-3 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-neutral-muted">Workspace</p>
          <nav aria-label="Main navigation" className="space-y-1">
            {navigation.filter((item) => !item.permissions || item.permissions.some((permission) => permissions.includes(permission))).map((item) => <NavigationEntry item={item} key={item.label} />)}
          </nav>
          <div className="mt-auto rounded-2xl bg-neutral-canvas p-4">
            <p className="text-xs font-semibold text-charcoal">Operations, in view</p>
            <p className="mt-1.5 text-[11px] leading-5 text-neutral-muted">Service activity and stock status from your live workspace.</p>
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <nav aria-label="Main navigation" className="flex gap-1 overflow-x-auto border-b border-neutral-border bg-white px-3 py-2 lg:hidden">
            {navigation.filter((item) => !item.permissions || item.permissions.some((permission) => permissions.includes(permission))).map((item) => <NavigationEntry compact item={item} key={item.label} />)}
          </nav>
          <main className="px-4 py-6 sm:px-6 sm:py-8 lg:px-8 lg:py-9">
            {signOutError ? <Notice className="mb-6" tone="error">{signOutError}</Notice> : null}
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}

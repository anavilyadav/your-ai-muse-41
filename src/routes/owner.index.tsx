import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { LayoutDashboard, Users, TrendingUp, Settings, Activity, Target, Upload, CalendarClock, CalendarCheck, Wallet, ClipboardList, MessageCircle, ShieldCheck, CreditCard, BookUser, Package, Trash2, ListChecks, Eye, EyeOff, PhoneCall, History } from "lucide-react";
import { RoleShell, Stat, type NavItem } from "@/components/yhc/RoleShell";
import { AuthGate, LoadingBlock, ErrorBlock } from "@/components/yhc/AuthGate";
import { fetchOwnerStats, fetchWeekRevenue, fetchStaff, fetchPurchaseOrders, fetchActiveTrash, fetchOpenComplaints } from "@/lib/db";
import { RoleSwitcher } from "@/components/yhc/RoleSwitcher";
import { KanhaPendingBanner } from "@/components/yhc/KanhaPendingBanner";

export const Route = createFileRoute("/owner/")({
  head: () => ({ meta: [{ title: "Owner Dashboard — YHC" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AuthGate allow={["OWNER"]}>
      <OwnerDashboard />
    </AuthGate>
  ),
});

export const OWNER_NAV: NavItem[] = [
  { to: "/owner", label: "Home", icon: LayoutDashboard, exact: true },
  { to: "/owner/staff", label: "Staff", icon: Users },
  { to: "/owner/patients", label: "Patients", icon: BookUser },
  { to: "/owner/reports", label: "Reports", icon: TrendingUp },
  { to: "/owner/control", label: "Control", icon: Settings },
  { to: "/owner/import", label: "Import", icon: Upload },
  { to: "/owner/data-quality", label: "Data Quality", icon: ListChecks },
];

function inr(n: number) {
  if (n >= 100000) return `₹${(n / 100000).toFixed(1)}L`;
  if (n >= 1000) return `₹${(n / 1000).toFixed(1)}k`;
  return `₹${n}`;
}

// Per-device screen-privacy toggle: hides revenue figures on the Owner's
// own device (e.g. handing the phone to someone, or someone looking over
// the shoulder) without affecting any other login or device. Persisted in
// localStorage since it's a personal display preference, not real data.
function useHideRevenue() {
  const [hidden, setHidden] = useState<boolean>(() => {
    try {
      return localStorage.getItem("yhc_hide_revenue") === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setHidden((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("yhc_hide_revenue", next ? "1" : "0");
      } catch {
        // ignore — worst case the preference doesn't persist this device
      }
      return next;
    });
  };
  return { hidden, toggle };
}

function OwnerDashboard() {
  const { hidden: hideRevenue, toggle: toggleHideRevenue } = useHideRevenue();
  const mask = (v: string) => (hideRevenue ? "••••" : v);
  const stats = useQuery({ queryKey: ["owner-stats"], queryFn: fetchOwnerStats, refetchInterval: 30_000 });
  const week = useQuery({ queryKey: ["owner-week"], queryFn: fetchWeekRevenue });
  const staff = useQuery({ queryKey: ["owner-staff"], queryFn: fetchStaff });
  const purchaseOrders = useQuery({ queryKey: ["purchase-orders"], queryFn: fetchPurchaseOrders });
  const pendingPoCount = (purchaseOrders.data ?? []).filter((po) => po.status === "PENDING" || po.status === "PARTIAL").length;
  const trash = useQuery({ queryKey: ["trash"], queryFn: fetchActiveTrash });
  const trashCount = (trash.data ?? []).length;
  // Owner previously had no way to reach /doctor/complaints at all (25 Sep
  // 2026, Dr. Yadav: "complaint... owner ko bhi nahi dikhti") — AuthGate
  // already allowed OWNER, it just had no link anywhere in Owner's own nav.
  const openComplaints = useQuery({ queryKey: ["open-complaints"], queryFn: fetchOpenComplaints });
  const openComplaintsCount = (openComplaints.data ?? []).length;
  const s = stats.data;
  const w = week.data ?? [];
  const max = Math.max(1, ...w.map((x) => x[1]));
  const staffCount = staff.data?.length ?? 0;
  const activeStaff = (staff.data ?? []).filter((u: any) => (u.status ?? "Active") === "Active").length;

  return (
    <RoleShell wide
      title="Owner Dashboard"
      subtitle="Yadav Homeo Clinic • Both Branches"
      nav={OWNER_NAV}
      right={
        <div className="flex items-center gap-1.5">
          {/* UI-032 (QA 16 Dec 2026): on a phone these four header buttons
              pushed Logout off-screen and hid the page title. Text labels
              now show from 640px up; phones get the icons only. */}
          <button
            onClick={toggleHideRevenue}
            aria-label={hideRevenue ? "Revenue hidden" : "Hide revenue"}
            className="rounded-full bg-white/15 text-primary-foreground text-[11px] px-2.5 sm:px-3 py-1.5 font-semibold inline-flex items-center gap-1"
          >
            {hideRevenue ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{hideRevenue ? "Hidden" : "Hide"}</span>
          </button>
          <RoleSwitcher />
          <Link
            to="/owner/health"
            aria-label="Health"
            className="rounded-full bg-white/15 text-primary-foreground text-[11px] px-2.5 sm:px-3 py-1.5 font-semibold inline-flex items-center gap-1"
          >
            <Activity className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Health</span>
          </Link>
        </div>
      }
    >
      {stats.isLoading ? (
        <LoadingBlock />
      ) : stats.isError ? (
        // RF-23: was an unconditional `?? 0` fallback on every stat below
        // (same fabricated-zero-dashboard failure mode as RF-06's Day
        // Summary), so a real fetch error on the Owner's own landing page
        // rendered a confident "Today's Revenue ₹0" instead of any
        // indication the numbers hadn't actually loaded.
        <ErrorBlock error={stats.error} onRetry={() => void stats.refetch()} />
      ) : (
        <>
          <div className="rounded-2xl bg-primary text-primary-foreground p-5 text-center">
            <div className="text-[13px] text-primary-foreground/70">Today's Revenue</div>
            <div className="text-4xl font-extrabold text-accent mt-1">{mask(inr(s?.todayRevenue ?? 0))}</div>
            <div className="flex justify-center gap-4 mt-2 text-[12px] text-primary-foreground/70">
              <span>Bajaj: {mask(inr(s?.todayRevenueBajaj ?? 0))}</span>
              <span>Jagatpura: {mask(inr(s?.todayRevenueJagatpura ?? 0))}</span>
            </div>
          </div>

          <div className="mt-3 flex gap-2">
            <Stat v={s?.todayVisits ?? 0} l="Patients" />
            <Stat v={s?.newToday ?? 0} l="New" tone="success" />
            {/* DASH-017: was every pending follow-up due today or earlier
                (170, all overdue) next to today's counts. Now today's only;
                the overdue backlog has its own line below. */}
            <Stat v={s?.followupsDueToday ?? 0} l="Follow-up aaj" />
            <Stat v={mask(inr(s?.monthRevenue ?? 0))} l="This Month" tone="accent" />
          </div>

          <KanhaPendingBanner />
          {(s?.followupsToday ?? 0) > (s?.followupsDueToday ?? 0) && (
            <Link
              to="/follow-up"
              className="mt-2 block rounded-xl bg-destructive/10 border border-destructive/30 px-3 py-2 text-[12px] font-semibold text-destructive"
            >
              ⚠ {(s?.followupsToday ?? 0) - (s?.followupsDueToday ?? 0)} follow-up overdue (pichhli tareekh ke, abhi bhi pending) — dekho →
            </Link>
          )}

          <div className="mt-3 rounded-2xl bg-surface border border-border p-4">
            <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
              This Week — Revenue
            </div>
            {hideRevenue ? (
              <div className="h-32 flex items-center justify-center text-[13px] text-muted-foreground font-semibold">
                •••• hidden hai — eye icon dabao dikhane ke liye
              </div>
            ) : (
              <div className="flex items-end gap-2 h-32">
                {w.map(([d, v], i) => (
                  <div key={i} className="flex-1 flex flex-col items-center gap-1">
                    <div className="text-[9px] text-muted-foreground font-semibold">{(v / 1000).toFixed(1)}k</div>
                    <div
                      className="w-full bg-accent rounded-t-md"
                      style={{ height: `${(v / max) * 90}px` }}
                    />
                    <div className="text-[11px] text-muted-foreground">{d}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      <div className="mt-3 grid grid-cols-2 gap-2">
        <Link to="/appointments" className="rounded-2xl bg-surface border border-border p-3.5">
          <CalendarCheck className="h-5 w-5 text-primary" />
          <div className="font-bold text-primary text-sm mt-1">Appointments</div>
          <div className="text-[11px] text-muted-foreground">Book · slot & time settings</div>
        </Link>
        <Link to="/doctor/complaints" className="rounded-2xl bg-surface border border-border p-3.5">
          <PhoneCall className="h-5 w-5 text-destructive" />
          <div className="font-bold text-primary text-sm mt-1">Complaint Calls{openComplaintsCount > 0 ? ` (${openComplaintsCount})` : ""}</div>
          <div className="text-[11px] text-muted-foreground">Reception ne register ki, jawab pending</div>
        </Link>
        <Link to="/owner/incentives" className="rounded-2xl bg-surface border border-border p-3.5">
          <Target className="h-5 w-5 text-accent-foreground" />
          <div className="font-bold text-primary text-sm mt-1">Incentives</div>
          <div className="text-[11px] text-muted-foreground">Staff performance</div>
        </Link>
        <Link to="/owner/staff" className="rounded-2xl bg-surface border border-border p-3.5">
          <Users className="h-5 w-5 text-primary" />
          <div className="font-bold text-primary text-sm mt-1">Staff ({staffCount})</div>
          <div className="text-[11px] text-muted-foreground">{activeStaff} active</div>
        </Link>
        <Link to="/owner/patients" className="rounded-2xl bg-surface border border-border p-3.5">
          <BookUser className="h-5 w-5 text-primary" />
          <div className="font-bold text-primary text-sm mt-1">Master Patient List</div>
          <div className="text-[11px] text-muted-foreground">Browse sabhi patients, search bhi</div>
        </Link>
        <Link to="/owner/followup-rules" className="rounded-2xl bg-surface border border-border p-3.5">
          <CalendarClock className="h-5 w-5 text-accent-foreground" />
          <div className="font-bold text-primary text-sm mt-1">Follow-up Rules</div>
          <div className="text-[11px] text-muted-foreground">Reminder sequences</div>
        </Link>
        <Link to="/owner/winback-tiers" className="rounded-2xl bg-surface border border-border p-3.5">
          <Target className="h-5 w-5 text-destructive" />
          <div className="font-bold text-primary text-sm mt-1">Win-back Tiers</div>
          <div className="text-[11px] text-muted-foreground">Lapsed patients</div>
        </Link>
        <Link to="/owner/holidays" className="rounded-2xl bg-surface border border-border p-3.5">
          <CalendarClock className="h-5 w-5 text-success" />
          <div className="font-bold text-primary text-sm mt-1">Holidays</div>
          <div className="text-[11px] text-muted-foreground">Greeting broadcasts</div>
        </Link>
        <Link to="/owner/payment-adjustments" className="rounded-2xl bg-surface border border-border p-3.5">
          <Wallet className="h-5 w-5 text-destructive" />
          <div className="font-bold text-primary text-sm mt-1">Payment Adjustments</div>
          <div className="text-[11px] text-muted-foreground">Overpayment refund/credit</div>
        </Link>
        <Link to="/purchase-orders" className="rounded-2xl bg-surface border border-border p-3.5">
          <Package className="h-5 w-5 text-accent-foreground" />
          <div className="font-bold text-primary text-sm mt-1">Purchase Orders{pendingPoCount > 0 ? ` (${pendingPoCount})` : ""}</div>
          <div className="text-[11px] text-muted-foreground">Vendor se mangwana — pending/partial</div>
        </Link>
        <Link to="/owner/payment-modes" className="rounded-2xl bg-surface border border-border p-3.5">
          <CreditCard className="h-5 w-5 text-primary" />
          <div className="font-bold text-primary text-sm mt-1">Payment Modes</div>
          <div className="text-[11px] text-muted-foreground">Cash/UPI/Card + custom</div>
        </Link>
        <Link to="/owner/case-tracking" className="rounded-2xl bg-surface border border-border p-3.5">
          <ClipboardList className="h-5 w-5 text-destructive" />
          <div className="font-bold text-primary text-sm mt-1">Case Tracking</div>
          <div className="text-[11px] text-muted-foreground">Online + walk-in, pending discussion</div>
        </Link>
        <Link to="/owner/whatsapp" className="rounded-2xl bg-surface border border-border p-3.5">
          <MessageCircle className="h-5 w-5 text-success" />
          <div className="font-bold text-primary text-sm mt-1">WhatsApp Delivery</div>
          <div className="text-[11px] text-muted-foreground">Sent / failed / opt-out</div>
        </Link>
        <Link to="/owner/audit-log" className="rounded-2xl bg-surface border border-border p-3.5">
          <ShieldCheck className="h-5 w-5 text-primary" />
          <div className="font-bold text-primary text-sm mt-1">Audit Log</div>
          <div className="text-[11px] text-muted-foreground">Har change ka record</div>
        </Link>
        <Link to="/owner/data-changes" className="rounded-2xl bg-surface border border-border p-3.5">
          <History className="h-5 w-5 text-primary" />
          <div className="font-bold text-primary text-sm mt-1">Data Changes</div>
          <div className="text-[11px] text-muted-foreground">Daily sheet se kiye sudhaar — pehle → ab</div>
        </Link>
        <Link to="/owner/card-index" className="rounded-2xl bg-surface border border-border p-3.5">
          <BookUser className="h-5 w-5 text-primary" />
          <div className="font-bold text-primary text-sm mt-1">Card Registers</div>
          <div className="text-[11px] text-muted-foreground">Kaun se number gayab hain — register wise</div>
        </Link>
        <Link to="/owner/trash" className="rounded-2xl bg-surface border border-border p-3.5">
          <Trash2 className="h-5 w-5 text-destructive" />
          <div className="font-bold text-primary text-sm mt-1">Trash{trashCount > 0 ? ` (${trashCount})` : ""}</div>
          <div className="text-[11px] text-muted-foreground">Aaj delete hui cheezein — restore karo</div>
        </Link>
      </div>
    </RoleShell>
  );
}

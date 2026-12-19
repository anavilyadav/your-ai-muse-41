import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { resolveScreenPermission } from "./staffPermissions";
import { toast } from "sonner";
import { supabase, SUPABASE_URL, type AppUser, type Role } from "./supabase";
import { withTimeout } from "./db";

// Idle auto-logout (17 Sep 2026, Dr. Yadav: "idle logout to chahiye hai,
// vapas se login kar sakte hain") — the RLS rollout (0043) made "signed
// in" the ONLY gate on real patient/payment data; an unattended device
// left logged in at reception is now the single biggest remaining risk
// surface, more than before. No mouse/touch/keyboard/scroll activity for
// this long signs the session out automatically, same as any real login
// still works fine afterward.
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;

export interface BackupDoctorConfig {
  userId: string;
  start: string; // ISO datetime
  end: string; // ISO datetime
  enabled: boolean;
}

export const RECEPTION_SCREENS: { key: string; label: string }[] = [
  { key: "register", label: "Registration" },
  { key: "queue", label: "Queue / Token Board" },
  { key: "search", label: "Patient Search" },
  { key: "patientDetail", label: "Patient Detail" },
  { key: "payment", label: "Payment Collection" },
  { key: "summary", label: "Day Summary" },
  { key: "followup", label: "Follow-up Calls" },
  { key: "leads", label: "Lead CRM" },
  { key: "delivery", label: "Delivery Tracking" },
  { key: "appointments", label: "Appointments" },
  { key: "outstanding", label: "Outstanding Dues" },
  { key: "tasks", label: "Tasks Hub" },
  { key: "caseTracking", label: "Case Tracking (Pending Discussion)" },
  // Call Desk (25 Sep 2026) — the unified entry point for appointment
  // booking, online follow-up requests, complaints, and inquiries. Kept as
  // its own separable permKey (not folded into "appointments" or "queue")
  // on purpose — see the reception-flow rebuild plan's "Deferred,
  // designed-for" note on keeping this narrow enough for a future
  // call-only role to be carved out of just this screen.
  { key: "callDesk", label: "Call Desk" },
  // Register Upload (19 Dec 2026): OFF for every role by default (role
  // switches saved false); the Owner turns it ON per person.
  { key: "registerUpload", label: "Register Upload (purani files ki photo)" },
  { key: "cardFill", label: "Card Number Bharo (bina card wale patient)" },
];

// 04 Aug 2026 — Operational Manual Part 7B: Owner wanted the same
// granular per-screen ON/OFF control for Case-DR, Doctor, and Pharmacy
// that Reception already had. The underlying mechanism (recp_perm:<role>:
// <key> in `settings`, read by hasReceptionPermission below) was already
// generic — it takes whatever the current effective role is, never
// actually hardcoded to RECP1/RECP2 — so these are just new screen lists
// using the same keys as each route's AuthGate permKey prop.
export const CASE_DR_SCREENS: { key: string; label: string }[] = [
  { key: "caseBoard", label: "Case Board" },
  { key: "caseForm", label: "Case Taking Form" },
  { key: "caseReference", label: "Reference Performa" },
  { key: "complaints", label: "Complaint Calls" },
  { key: "registerUpload", label: "Register Upload (purani files ki photo)" },
];

export const DOCTOR_SCREENS: { key: string; label: string }[] = [
  { key: "rxQueue", label: "Prescription Queue" },
  { key: "rxConsult", label: "Write Prescription" },
  { key: "rxDashboard", label: "Doctor Dashboard" },
  { key: "rxHistory", label: "Rx History" },
  { key: "caseReference", label: "Reference Performa" },
  // Same "complaints" permKey /doctor/complaints already uses for CASE_DR
  // (see CASE_DR_SCREENS above) — added here too (25 Sep 2026) now that
  // Prescribing Dr's own nav links to it, so Owner Control can toggle it
  // per-role for Doctor the same way it already could for Case-DR.
  { key: "complaints", label: "Complaint Calls" },
];

export const PHARMACY_SCREENS: { key: string; label: string }[] = [
  { key: "pharmacyQueue", label: "Pharmacy Queue" },
  { key: "dispense", label: "Dispense Medicine" },
  { key: "inventory", label: "Inventory" },
  { key: "medicineMaster", label: "Medicine Master" },
];

// Phase 1 #11 — feature-level permissions, one layer more granular than
// RECEPTION_SCREENS above. Those gate an ENTIRE screen; these gate one
// specific action inside a screen that's otherwise ON, using the exact
// same recp_perm:<role>:<key> mechanism (hasReceptionPermission doesn't
// care whether the key is a screen or a feature — any string works).
// Starts with one concrete example tied to an existing decision that
// wasn't actually wired up anywhere in code: partial payment was
// supposed to need Owner/Doctor involvement, but any RECP1/RECP2 with
// the Payment screen ON could save one unrestricted. Add more entries
// here as specific actions need their own gate — no new plumbing needed,
// this list plus a hasReceptionPermission(key) check at the action is
// the whole mechanism.
export const RECEPTION_FEATURES: { key: string; label: string }[] = [
  { key: "payment.partial", label: "Partial Payment (full amount na aane par)" },
];

interface AuthCtx {
  user: AppUser | null;
  viewAsRole: Role | null; // OWNER can preview other roles
  loading: boolean;
  // Phase 1 #7 — distinguishes "there is no session, go to /login" from
  // "there IS a valid session, but OUR profile fetch from the users table
  // timed out/failed" (slow network). These must not be treated the same:
  // the old code collapsed both into "no user" once loading finished,
  // which bounced a genuinely-logged-in staff member on slow network
  // straight back to the login screen right after they'd just signed in.
  profileLoadFailed: boolean;
  retryLoadProfile: () => void;
  backupDoctorActive: boolean; // true if THIS user currently has temporary backup-doctor access
  hasReceptionPermission: (screenKey: string) => boolean;
  signIn: (mobile: string, pin: string) => Promise<string | null>; // null = ok, else error msg
  signOut: () => Promise<void>;
  setViewAsRole: (r: Role | null) => void;
}

const Ctx = createContext<AuthCtx | null>(null);

// Where the Owner "view as" preview used to be saved. It is no longer saved
// anywhere (see setViewAsRole); the key is only cleared from old installs.
const LS_VIEW = "yhc-viewas";

function isBackupActiveNow(cfg: BackupDoctorConfig | null, userId: string | undefined): boolean {
  if (!cfg || !cfg.enabled || !userId) return false;
  if (cfg.userId !== userId) return false;
  const now = Date.now();
  const start = Date.parse(cfg.start);
  const end = Date.parse(cfg.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  return now >= start && now <= end;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileLoadFailed, setProfileLoadFailed] = useState(false);
  const [viewAsRole, setViewAsRoleState] = useState<Role | null>(null);
  const [backupDoctorActive, setBackupDoctorActive] = useState(false);
  const [receptionPerms, setReceptionPerms] = useState<Record<string, boolean>>({});
  // Distinguishes "loaded successfully, nothing explicitly restricted"
  // from "failed to load, we don't actually know" — these must NOT
  // behave the same way. See hasReceptionPermission below.
  const [permsLoaded, setPermsLoaded] = useState(false);
  const permsLoadedRef = useRef(false);
  const userIdRef = useRef<string | undefined>(undefined);
  // The raw Supabase Auth session's user id — kept separately from `user`
  // (our own users-table profile) so retryLoadProfile knows what to
  // re-fetch even when the profile load itself failed and `user` is null.
  const authUserIdRef = useRef<string | undefined>(undefined);

  const loadUser = async (uid: string) => {
    try {
      const { data, error } = await withTimeout(
        Promise.resolve(supabase.from("users").select("id,name,mobile,role,branch").eq("id", uid).maybeSingle()),
        12_000,
        "Load user",
      );
      if (error || !data) return null;
      return data as AppUser;
    } catch {
      // A stalled request here must not leave the whole app stuck on the
      // "Loading…" screen forever (setLoading(false) below only runs
      // after this resolves, one way or another).
      return null;
    }
  };

  // Phase 1 #7: wraps loadUser so a slow-network timeout sets
  // profileLoadFailed=true (session is real, our fetch just didn't
  // finish) instead of leaving the caller to conflate it with "no
  // session at all".
  const attemptLoadUser = async (authUserId: string) => {
    authUserIdRef.current = authUserId;
    const u = await loadUser(authUserId);
    // No profile could mean a slow network (show retry) or that the Owner
    // removed this staff member — then sign out instead of offering a retry.
    if (!u && (await isRemovedFromStaff())) {
      await kickOutRemovedStaff();
      return null;
    }
    setUser(u);
    setProfileLoadFailed(!u);
    return u;
  };

  // Removed staff (Owner → Staff → Remove) must not keep using an app that
  // is already open (Dr. Yadav, 22 Oct 2026). The database already refuses
  // their requests (0097); this tells them why and signs them out. Only a
  // definite answer counts — a network failure is never treated as removal.
  const isRemovedFromStaff = async (): Promise<boolean> => {
    try {
      const { data, error } = await withTimeout(Promise.resolve(supabase.rpc("my_staff_status")), 8_000, "Staff status");
      // Only a definite "REMOVED" counts. "NONE" also comes back while a
      // session token is being refreshed, and must never sign anyone out.
      return !error && data === "REMOVED";
    } catch {
      return false;
    }
  };
  const kickedOutRef = useRef(false);
  const kickOutRemovedStaff = async () => {
    if (kickedOutRef.current) return;
    kickedOutRef.current = true;
    toast.error("Aapka access hata diya gaya hai — Owner se baat karein.");
    await signOut();
    kickedOutRef.current = false;
  };

  const retryLoadProfile = () => {
    const uid = authUserIdRef.current;
    if (!uid) return;
    setLoading(true);
    attemptLoadUser(uid).then(async (u) => {
      userIdRef.current = u?.id;
      await refreshBackupDoctorStatus(u?.id);
      await refreshReceptionPerms();
      setLoading(false);
    });
  };

  const refreshBackupDoctorStatus = async (currentUserId: string | undefined) => {
    if (!currentUserId) {
      setBackupDoctorActive(false);
      return;
    }
    try {
      const { data } = await withTimeout(
        Promise.resolve(supabase.from("settings").select("value").eq("key", "backup_doctor_config").maybeSingle()),
        12_000,
        "Backup-doctor status",
      );
      const cfg: BackupDoctorConfig | null = data?.value ? JSON.parse(data.value) : null;
      setBackupDoctorActive(isBackupActiveNow(cfg, currentUserId));
    } catch {
      setBackupDoctorActive(false);
    }
  };

  // `keepOnFailure`: the periodic background refresh keeps the last good
  // permissions on a network blip instead of locking every screen.
  const refreshReceptionPerms = async (keepOnFailure = false) => {
    try {
      // Role switches (recp_perm:) plus per-person switches (user_perm:,
      // 18 Dec 2026). Both must load, or we fail closed below.
      const [roleRes, userRes] = await withTimeout(
        Promise.all([
          Promise.resolve(supabase.from("settings").select("key,value").like("key", "recp_perm:%")),
          Promise.resolve(supabase.from("settings").select("key,value").like("key", "user_perm:%")),
        ]),
        12_000,
        "Reception permissions",
      );
      if (roleRes.error) throw roleRes.error;
      if (userRes.error) throw userRes.error;
      const map: Record<string, boolean> = {};
      [...(roleRes.data ?? []), ...(userRes.data ?? [])].forEach((r: any) => {
        map[r.key] = r.value === "true" || r.value === true;
      });
      setReceptionPerms(map);
      setPermsLoaded(true);
      permsLoadedRef.current = true;
    } catch {
      if (keepOnFailure && permsLoadedRef.current) return;
      // A fetch failure (or now, a timeout) is NOT the same as "nothing
      // was ever restricted" — audit P1 #14. Leaving permsLoaded false
      // makes hasReceptionPermission fail closed below, instead of
      // silently granting every RECP1/RECP2 screen just because a
      // network blip happened. The dedicated 20s retry loop below means
      // a transient failure self-heals instead of leaving a RECP1/RECP2
      // user locked out of every gated screen for their whole session.
      setReceptionPerms({});
      setPermsLoaded(false);
      permsLoadedRef.current = false;
    }
  };

  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      if (data.session?.user) {
        const u = await attemptLoadUser(data.session.user.id);
        if (!mounted) return;
        userIdRef.current = u?.id;
        await refreshBackupDoctorStatus(u?.id);
        await refreshReceptionPerms();
      }
      if (mounted) {
        // Owner "view as" preview is never restored on load. It used to be
        // saved (localStorage, then sessionStorage), and the installed
        // MacBook/iPhone apps kept bringing the Owner back to the Reception
        // screen; an app open or reload now always starts as the real role.
        try {
          localStorage.removeItem(LS_VIEW);
          sessionStorage.removeItem(LS_VIEW);
        } catch {}
        setLoading(false);
      }
    });
    const { data: sub } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (session?.user) {
        const u = await attemptLoadUser(session.user.id);
        userIdRef.current = u?.id;
        await refreshBackupDoctorStatus(u?.id);
        await refreshReceptionPerms();
      } else {
        // A genuine sign-out/no-session — this is the real "go to
        // /login" case, distinct from a profile-load failure above.
        authUserIdRef.current = undefined;
        setUser(null);
        setProfileLoadFailed(false);
        userIdRef.current = undefined;
        setBackupDoctorActive(false);
      }
    });
    // A staff member removed while their app is open is signed out within a
    // minute, or as soon as they come back to the app.
    const checkStillStaff = async () => {
      if (userIdRef.current && (await isRemovedFromStaff())) await kickOutRemovedStaff();
    };
    const removedCheck = setInterval(checkStillStaff, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") void checkStillStaff(); };
    document.addEventListener("visibilitychange", onVisible);
    // Re-check every 5 minutes in case a backup window starts/ends mid-session.
    const interval = setInterval(() => {
      refreshBackupDoctorStatus(userIdRef.current);
      // 18 Dec 2026: the Owner's per-staff / per-role switches reach an
      // open session within 5 minutes, without a fresh login.
      if (userIdRef.current && permsLoadedRef.current) void refreshReceptionPerms(true);
    }, 5 * 60 * 1000);
    // Separate, much faster retry specifically for reception permissions —
    // if the one attempt above failed (network blip), a RECP1/RECP2 user
    // would otherwise stay fail-closed out of every gated screen for the
    // rest of their session. This keeps quietly retrying every 20s until
    // it succeeds, then becomes a no-op (permsLoadedRef.current check is
    // cheap — no real cost to leaving it running for the session).
    const permsRetry = setInterval(() => {
      if (!permsLoadedRef.current && userIdRef.current) refreshReceptionPerms();
    }, 20_000);
    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
      clearInterval(interval);
      clearInterval(permsRetry);
      clearInterval(removedCheck);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // Direct Supabase Auth sign-in — used when the staff-signin edge function
  // is unavailable (not deployed on this project / CORS preflight blocked /
  // offline gateway). Without this the whole app was unusable: the browser
  // never reached the function and every attempt showed the generic
  // "Network issue — dobara try karo".
  //
  // FIX (17 Sep 2026, RLS rollout): this used to look up the staff
  // member's real auth email from `users` first, falling back to the
  // conventional `${mobile}@yhcos.in` pattern only if that query failed.
  // Now that `users` requires an authenticated session to read (0043) —
  // which is exactly what this function is still trying to establish —
  // that lookup can never succeed here and would just silently no-op
  // through the catch block every time. Every staff account is
  // provisioned with the conventional email by create-staff-login, so
  // going straight to it is both correct and one less doomed network
  // call in an already-degraded path.
  const signInDirect = async (cleaned: string, pin: string) => {
    const email = `${cleaned}@yhcos.in`;
    const { data: signInData, error } = await supabase.auth.signInWithPassword({ email, password: pin });
    if (error || !signInData?.session) {
      // A genuine connectivity failure surfaces as a fetch/network error,
      // not as invalid credentials — keep the two messages distinct.
      const msg = String(error?.message ?? "");
      if (/fetch|network|Failed to fetch/i.test(msg)) return "Network issue — dobara try karo";
      return "Mobile ya PIN galat hai";
    }
    return null;
  };

  // A fresh login always starts as the account's own role — never inside
  // an Owner preview left over from before.
  const signIn = async (mobile: string, pin: string) => {
    const err = await signInWithLockout(mobile, pin);
    if (!err) setViewAsRole(null);
    return err;
  };

  const signInWithLockout = async (mobile: string, pin: string) => {
    const cleaned = mobile.replace(/\D/g, "");
    if (cleaned.length !== 10 || pin.length < 4) return "Mobile ya PIN galat hai";
    // Proxied through staff-signin (audit P1-14) so a server-side lockout
    // (5 failed attempts -> 15 min) can be enforced — calling
    // supabase.auth.signInWithPassword directly here, like before, would
    // have no way to know or care how many times this mobile just failed.
    // If that function isn't reachable we still sign in directly rather
    // than locking every staff member out of the app.
    try {
      const res = await withTimeout(
        fetch(`${SUPABASE_URL}/functions/v1/staff-signin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mobile: cleaned, pin }),
        }),
        15_000,
        "Sign in",
      );
      // 404 = function not deployed, 5xx = gateway/boot failure. Neither
      // says anything about this user's credentials, so fall back.
      if (res.status === 404 || res.status >= 500) return await signInDirect(cleaned, pin);
      const data = await res.json().catch(() => ({}) as any);
      if (!res.ok || !data?.access_token) {
        return data?.error || "Mobile ya PIN galat hai";
      }
      const { error: setErr } = await supabase.auth.setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
      });
      if (setErr) return "Login mein dikkat aayi, dobara try karo";
      return null;
    } catch {
      // Network error / CORS preflight block / timeout — the request never
      // produced a response, so try the direct path before giving up.
      return await signInDirect(cleaned, pin);
    }
  };


  const signOut = async () => {
    await supabase.auth.signOut();
    try {
      sessionStorage.removeItem(LS_VIEW);
      localStorage.removeItem(LS_VIEW);
    } catch {}
    setViewAsRoleState(null);
  };

  // Preview is in-memory only — it ends on reload or app restart.
  const setViewAsRole = (r: Role | null) => {
    setViewAsRoleState(r);
  };

  const hasReceptionPermission = (screenKey: string): boolean => {
    if (!user) return false;
    // Mirror useEffectiveRole()'s logic here (not a call to that hook,
    // since this function lives inside AuthProvider itself) — Owner
    // previewing as another role must see the same permission gates a
    // real account of that role would, not "always allowed" just because
    // the underlying account is OWNER.
    const effectiveRole = user.role === "OWNER" && viewAsRole ? viewAsRole : user.role;
    // 04 Aug 2026: was `if (effectiveRole !== "RECP1" && effectiveRole !==
    // "RECP2") return true` — hardcoded to only ever gate those two roles,
    // which meant the Case-DR/Doctor/Pharmacy screen toggles Owner could
    // set in Control Centre (CASE_DR_SCREENS/DOCTOR_SCREENS/
    // PHARMACY_SCREENS below) were saved but silently had no effect: this
    // function returned true regardless before ever checking them. Owner
    // itself must stay ungated (acting as OWNER, not previewing) — every
    // other role is a candidate for gating now.
    if (effectiveRole === "OWNER") return true;
    // Fail closed: if the permissions fetch hasn't succeeded yet (still
    // loading, or failed), we genuinely don't know what's restricted —
    // that must not be treated as "nothing is restricted."
    if (!permsLoaded) return false;
    // Person's own switch (not while the Owner previews a role), else the
    // role switch, else ON — see src/lib/staffPermissions.ts.
    return resolveScreenPermission(receptionPerms, {
      userId: user.id,
      role: effectiveRole,
      screenKey,
      applyUserOverride: user.role !== "OWNER",
    });
  };

  // Only tracks activity while someone is actually signed in — nothing to
  // time out on the login screen itself. Uses a ref, not state, for the
  // last-activity timestamp so a mousemove doesn't trigger a re-render on
  // every pixel; the interval is the only thing that ever reads it.
  useEffect(() => {
    if (!user) return;
    const lastActivity = { current: Date.now() };
    const markActive = () => { lastActivity.current = Date.now(); };
    const events: (keyof WindowEventMap)[] = ["mousedown", "mousemove", "keydown", "touchstart", "scroll"];
    events.forEach((e) => window.addEventListener(e, markActive, { passive: true }));
    const interval = setInterval(() => {
      if (Date.now() - lastActivity.current >= IDLE_TIMEOUT_MS) {
        toast.error("15 min se koi activity nahi thi — security ke liye logout ho gaya. Dobara login karo.");
        signOut();
      }
    }, 30_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, markActive));
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  return (
    <Ctx.Provider
      value={{ user, viewAsRole, loading, profileLoadFailed, retryLoadProfile, backupDoctorActive, hasReceptionPermission, signIn, signOut, setViewAsRole }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth must be inside AuthProvider");
  return c;
}

/** Effective role: owner can view as another role; a designated backup
 * doctor gets temporary DOCTOR access during their configured window. */
export function useEffectiveRole(): Role | null {
  const { user, viewAsRole, backupDoctorActive } = useAuth();
  if (!user) return null;
  if (user.role === "OWNER" && viewAsRole) return viewAsRole;
  if (backupDoctorActive && user.role !== "OWNER") return "DOCTOR";
  return user.role;
}

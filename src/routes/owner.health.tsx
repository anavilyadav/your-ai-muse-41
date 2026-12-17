import { PatientIdChip } from "@/components/yhc/PatientIdChip";
import { createFileRoute } from "@tanstack/react-router";
import { AuthGate, LoadingBlock, ErrorBlock } from "@/components/yhc/AuthGate";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RoleShell, Badge } from "@/components/yhc/RoleShell";
import { runHealthChecks, fetchStockIssues, fetchStaleOpenVisits, fetchSystemAlerts, resolveSystemAlert, fetchSchemaVersionStatus, systemIdLabel } from "@/lib/db";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/owner/health")({
  head: () => ({ meta: [{ title: "System Health — Owner" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AuthGate allow={["OWNER"]}>
      <HealthPage />
    </AuthGate>
  ),
});

type Result = { label: string; ok: boolean; detail: string };

function HealthPage() {
  const qc = useQueryClient();
  const [results, setResults] = useState<Result[] | null>(null);
  const [running, setRunning] = useState(false);
  const issues = useQuery({ queryKey: ["stock-issues"], queryFn: () => fetchStockIssues() });
  const stale = useQuery({ queryKey: ["stale-open-visits"], queryFn: fetchStaleOpenVisits });
  const alerts = useQuery({ queryKey: ["system-alerts"], queryFn: fetchSystemAlerts });
  const schemaVersion = useQuery({ queryKey: ["schema-version"], queryFn: fetchSchemaVersionStatus });

  const dismissAlert = async (id: string) => {
    await resolveSystemAlert(id);
    qc.invalidateQueries({ queryKey: ["system-alerts"] });
  };

  const run = async () => {
    if (running) return;
    setRunning(true);
    try {
      const r = await runHealthChecks();
      setResults(r);
      const failCount = r.filter((x) => !x.ok).length;
      if (failCount === 0) toast.success("Sab checks pass ho gaye");
      else toast.error(`${failCount} check(s) fail hue`);
    } catch {
      toast.error("Health check chal nahi paaya. Dobara try karein.");
    } finally {
      setRunning(false);
    }
  };

  const okCount = results?.filter((h) => h.ok).length ?? 0;
  const failCount = (results?.length ?? 0) - okCount;

  return (
    <RoleShell wide title="System Health" subtitle="Live Supabase checks" showBack>
      {(alerts.isLoading || issues.isLoading || stale.isLoading || schemaVersion.isLoading) && (
        <div className="mb-3"><LoadingBlock label="Health data load ho raha hai…" /></div>
      )}
      {alerts.isError && (
        <div className="mb-3"><ErrorBlock error={alerts.error} onRetry={() => void alerts.refetch()} /></div>
      )}
      {issues.isError && (
        <div className="mb-3"><ErrorBlock error={issues.error} onRetry={() => void issues.refetch()} /></div>
      )}
      {stale.isError && (
        <div className="mb-3"><ErrorBlock error={stale.error} onRetry={() => void stale.refetch()} /></div>
      )}
      {schemaVersion.isError && (
        <div className="mb-3"><ErrorBlock error={schemaVersion.error} onRetry={() => void schemaVersion.refetch()} /></div>
      )}
      {schemaVersion.data && !schemaVersion.data.upToDate && (
        <div className="mb-4 rounded-xl bg-destructive/10 border border-destructive/30 p-3">
          <div className="text-[13px] font-bold text-destructive">⚠ Database update pending</div>
          <p className="text-[11px] text-destructive/90 mt-1">
            Ye app code database ke version <span className="font-mono">{schemaVersion.data.expected}</span> ki
            umeed kar raha hai, lekin database mein sirf{" "}
            <span className="font-mono">{schemaVersion.data.latestApplied ?? "koi bhi nahi"}</span> tak apply hai.
            Kuch features kaam na kare jab tak ye migration run na ho — Claude ko batao.
          </p>
        </div>
      )}
      {schemaVersion.data && schemaVersion.data.upToDate && (
        <div className="mb-4 rounded-xl bg-success/10 border border-success/30 p-2.5 text-[11px] text-success font-semibold flex items-center justify-between">
          <span>✓ Database schema up to date ({schemaVersion.data.totalApplied} migrations applied)</span>
        </div>
      )}
      {alerts.data && alerts.data.length > 0 && (
        <div className="mb-4">
          {/* FIXED (master audit, RF-24): this used to always say "RPC missing,
              run a migration" regardless of what the alerts below actually are —
              nightly health warnings, WhatsApp failure rates, backup failures,
              etc. now land here too, not just RPC-fallback logging. Read the
              actual list below to know what's really wrong; don't assume RPC. */}
          <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-2.5 mb-2 text-[11px] text-destructive font-semibold">
            ⚠ {alerts.data.total ?? alerts.data.length} system alert{(alerts.data.total ?? alerts.data.length) > 1 ? "s" : ""} — neeche list padho, har alert alag reason ho sakta hai (RPC missing, WhatsApp fail rate, backup failure, waghera). Ek hi alert baar baar aaye to ek hi line me "×N" dikhta hai.
            {(alerts.data.total ?? 0) > alerts.data.length && ` Sirf naye ${alerts.data.length} dikh rahe hain.`}
          </div>
          <ul className="space-y-2">
            {alerts.data.map((a) => (
              <li key={a.id} className="rounded-xl bg-surface border border-destructive/30 border-l-[4px] p-3">
                <div className="text-[13px] text-primary font-semibold">{a.message}</div>
                <div className="flex items-center justify-between mt-1.5">
                  <span className="text-[10px] text-muted-foreground">
                    {(a.repeat_count ?? 1) > 1
                      ? `×${a.repeat_count} baar · pehli ${new Date(a.created_at).toLocaleDateString("en-IN")} · aakhri ${new Date(a.last_seen_at ?? a.created_at).toLocaleString("en-IN")}`
                      : new Date(a.last_seen_at ?? a.created_at).toLocaleString("en-IN")}
                  </span>
                  <button onClick={() => dismissAlert(a.id)} className="text-[11px] font-semibold text-primary underline">
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!results ? (
        <div className="rounded-2xl bg-surface border border-border p-6 text-center">
          <div className="text-sm text-muted-foreground">"Run Health Check Now" dabao — real Supabase connectivity aur table counts check karega</div>
        </div>
      ) : (
        <>
          <div className={cn("rounded-2xl p-5 text-center", failCount === 0 ? "bg-success/10" : "bg-destructive/10")}>
            <div className="text-3xl">{failCount === 0 ? "✓" : "⚠"}</div>
            <div className={cn("text-[17px] font-extrabold mt-1", failCount === 0 ? "text-success" : "text-destructive")}>
              {failCount === 0 ? "System Healthy" : "Issues Found"}
            </div>
            <div className="text-[12px] text-muted-foreground mt-0.5">{okCount} OK • {failCount} failing</div>
          </div>
          <ul className="mt-3 space-y-2">
            {results.map((h, i) => (
              <li
                key={i}
                className={cn(
                  "rounded-2xl bg-surface border border-border border-l-[4px] p-3.5 flex justify-between items-center gap-3",
                  h.ok ? "border-l-success" : "border-l-destructive",
                )}
              >
                <div className="min-w-0">
                  <div className="text-sm text-primary font-semibold">{h.label}</div>
                  <div className="text-[11px] text-muted-foreground truncate">{h.detail}</div>
                </div>
                <Badge tone={h.ok ? "success" : "destructive"}>{h.ok ? "✓ OK" : "✗ Fail"}</Badge>
              </li>
            ))}
          </ul>
        </>
      )}
      {issues.data && issues.data.length > 0 && (
        <div className="mt-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground mb-2">
            Recent Stock Issues (Pharmacy)
          </div>
          <ul className="space-y-2">
            {issues.data.map((i: any) => (
              <li key={i.id} className="rounded-xl bg-destructive/10 border border-destructive/30 p-3">
                <div className="text-[13px] text-primary">{i.new_value}</div>
                <div className="text-[10px] text-muted-foreground mt-1">
                  {i.created_at ? new Date(i.created_at).toLocaleString("en-IN") : ""}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {stale.data && stale.data.length > 0 && (
        <div className="mt-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground mb-2">
            Open visits older than 30 days ({stale.data.length})
          </div>
          <div className="rounded-xl bg-accent/15 border border-accent/40 p-2.5 mb-2 text-[11px] text-primary">
            Ye visits abhi bhi "open" hain (DONE nahi hue) lekin 30+ din purane hain — isiliye ab Doctor/Case-DR/Pharmacy queue mein nahi dikhte. Genuinely stuck cases ho sakte hain — check kar lo.
          </div>
          <ul className="space-y-2">
            {stale.data.map((v: any) => (
              <li key={v.id} className="rounded-xl bg-surface border border-border p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-primary">{v.patient?.name ?? "—"} <PatientIdChip patient={v.patient} /></div>
                  <div className="text-[11px] text-muted-foreground">{v.visit_date} • Token {v.token_number ?? "—"} • {v.visit_status}</div>
                </div>
                <Badge tone="destructive">{v.visit_status}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
      <button
        onClick={run}
        disabled={running}
        className="mt-4 w-full rounded-full bg-primary text-primary-foreground font-bold py-3 text-sm disabled:opacity-50"
      >
        {running ? "Running…" : "Run Health Check Now"}
      </button>
    </RoleShell>
  );
}

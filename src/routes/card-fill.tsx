import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard } from "lucide-react";
import { AuthGate, ErrorBlock, LoadingBlock } from "@/components/yhc/AuthGate";
import { RoleShell } from "@/components/yhc/RoleShell";
import { CardNumberModal } from "@/components/yhc/CardNumberModal";
import { fetchPatientsWithoutCard, type NoCardPatient } from "@/lib/db";

// Card Number Bharo (19 Dec 2026, Dr. Yadav: "staff ek ek krke bhar
// dega"): every patient with no card number, newest first. Staff look the
// patient up in the paper register / sheet and give the card here.

export const Route = createFileRoute("/card-fill")({
  head: () => ({ meta: [{ title: "Card Number Bharo — YHC" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AuthGate allow={["RECP1", "RECP2", "OWNER"]} permKey="cardFill">
      <CardFillPage />
    </AuthGate>
  ),
});

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" });

function CardFillPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["no-card-patients"], queryFn: fetchPatientsWithoutCard });
  const [filter, setFilter] = useState("");
  const [onlyApp, setOnlyApp] = useState(false);
  const [editing, setEditing] = useState<NoCardPatient | null>(null);
  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (q.data ?? []).filter((p) => (!onlyApp || !p.imported_batch) && (!f || p.name.toLowerCase().includes(f) || (p.mobile ?? "").includes(f)));
  }, [q.data, filter, onlyApp]);

  return (
    <RoleShell title="Card Number Bharo" subtitle="Jin patients ka card number khaali hai" showBack>
      {q.isLoading ? <LoadingBlock /> : q.isError ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          <div className="rounded-2xl bg-primary text-primary-foreground p-3.5">
            <div className="text-[15px] font-extrabold inline-flex items-center gap-2"><CreditCard className="h-4 w-4" /> {(q.data ?? []).length} patients ka card number nahi hai</div>
            <div className="mt-1 text-[12px] opacity-90">Register / sheet me dekh ke sahi card do. Bhar dete hi naam list se hat jayega.</div>
          </div>
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Naam ya mobile se dhoondho" className="mt-3 w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-sm" />
          <label className="mt-2 flex items-center gap-2 text-[12px] font-semibold text-primary">
            <input type="checkbox" checked={onlyApp} onChange={(e) => setOnlyApp(e.target.checked)} className="h-4 w-4" /> Sirf app me register hue (import wale nahi)
          </label>
          <ul className="mt-2 space-y-1.5">
            {rows.map((p) => (
              <li key={p.id} className="rounded-xl border border-border bg-surface px-3 py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-bold text-primary truncate">{p.name}</div>
                  <div className="text-[12px] text-muted-foreground">{p.mobile || "mobile nahi"} · {p.imported_batch ? "import" : "app me register"} {fmt(p.created_at)}</div>
                </div>
                <button onClick={() => setEditing(p)} className="shrink-0 rounded-full bg-accent text-accent-foreground px-3.5 py-2 text-[12px] font-bold">Card do</button>
              </li>
            ))}
            {rows.length === 0 && <li className="text-center text-xs text-muted-foreground py-6">Koi nahi.</li>}
          </ul>
        </>
      )}
      {editing && (
        <CardNumberModal
          patient={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); qc.invalidateQueries({ queryKey: ["no-card-patients"] }); }}
        />
      )}
    </RoleShell>
  );
}

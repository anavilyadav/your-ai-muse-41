// Kanha (AI) appointment requests on the Leads page (15 Dec 2026, Dr. Yadav).
//
// The WhatsApp bot only takes a PREFERRED time. Staff call the patient,
// confirm it or offer the nearest free time (new-case case history is
// usually before 5 PM), and press "Pakka karo", which opens the normal
// New Appointment form prefilled as a New Case. If the clinic has to move
// a confirmed time later, "Samay badlo" opens the normal reschedule form.
// Nothing here sends a WhatsApp; staff tell the patient themselves.
//
// 17 Dec 2026: Kanha no longer hands chats to a human (the AiSensy chat
// went silent and nobody watched that inbox). It keeps replying and pushes
// "Staff chahiye: ...", "Follow-up <card>" or "Payment done - verify"
// requests too. Those show a coloured kind badge and close with "Ho gaya"
// (status DONE). A card stays here until staff close it.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, ChevronDown, ChevronUp, PhoneCall, CheckCircle2, XCircle, CalendarClock, Check } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import {
  fetchAiBotRequests, confirmAiBotRequest, cancelAiBotRequest, doneAiBotRequest, fetchAppointmentById,
  aiRequestCallMobile, maskMobile, type AiBotRequest,
} from "@/lib/db";
import { NewAppointmentModal, RescheduleModal } from "@/routes/appointments";
import { aiRequestKind, AI_REQUEST_KIND_LABEL, type AiRequestKind } from "@/lib/aiRequestKind";

const KIND_STYLE: Record<AiRequestKind, string> = {
  STAFF: "bg-destructive text-destructive-foreground",
  PAYMENT: "bg-accent text-accent-foreground",
  FOLLOWUP: "bg-primary/15 text-primary",
  NEW_PATIENT: "bg-success/15 text-success",
};

function ago(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (min < 60) return `${min} min pehle`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} ghante pehle`;
  return `${Math.round(h / 24)} din pehle`;
}

function branchFromMode(mode: string | null): string {
  return mode && /jagatpura/i.test(mode) ? "JAGATPURA" : "BAJAJ_NAGAR";
}

const isOnline = (mode: string | null) => !!mode && /online/i.test(mode);

export function AiBotRequests() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [open, setOpen] = useState(true);
  const [confirming, setConfirming] = useState<AiBotRequest | null>(null);
  const [moving, setMoving] = useState<{ req: AiBotRequest; appt: any } | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["ai-bot-requests"],
    queryFn: fetchAiBotRequests,
    refetchInterval: 60_000,
  });
  const rows = data ?? [];
  const waiting = rows.filter((r) => r.status === "NEW");

  if (isLoading || isError || rows.length === 0) return null;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["ai-bot-requests"] });
    qc.invalidateQueries({ queryKey: ["leads"] });
    qc.invalidateQueries({ queryKey: ["appointments"] });
  };

  const cancel = async (r: AiBotRequest) => {
    const note = window.prompt("Cancel kyun? (jaise: patient ne mana kiya, number band)");
    if (note === null) return;
    const res = await cancelAiBotRequest(r.id, { staffName: user?.name, note });
    if (!res.success) { toast.error("Save nahi hua: " + res.error); return; }
    toast.success("Request cancel ho gayi");
    refresh();
  };

  const markDone = async (r: AiBotRequest) => {
    // 17 Dec 2026 (Dr. Yadav): some people send an OLD payment screenshot.
    // A screenshot is never proof; staff confirm from the bank/UPI app.
    if (aiRequestKind(r.health_concern) === "PAYMENT") {
      const seen = window.confirm(
        "Screenshot proof nahi hai.\n\nKya aapne bank / UPI app me khud dekha ki AAJ ka (ya bataye din ka) sahi amount sach me aaya hai?\n\nOK = haan, paisa mila. Cancel = abhi check nahi kiya.",
      );
      if (!seen) return;
    }
    const note = window.prompt(
      aiRequestKind(r.health_concern) === "PAYMENT"
        ? "Kitna mila, kis date ka, UTR / transaction ID?"
        : "Kya kiya? (jaise: call karke baat ho gayi)",
    );
    if (note === null) return;
    const res = await doneAiBotRequest(r.id, { staffName: user?.name, note });
    if (!res.success) { toast.error("Save nahi hua: " + res.error); return; }
    toast.success("Ho gaya, card band");
    refresh();
  };

  const openMove = async (r: AiBotRequest) => {
    if (!r.appointment_id) return;
    try {
      const appt = await fetchAppointmentById(r.appointment_id);
      if (!appt) { toast.error("Appointment nahi mila"); return; }
      setMoving({ req: r, appt });
    } catch (e) {
      toast.error(String(e));
    }
  };

  return (
    <section className="mt-3 rounded-2xl border border-primary/30 bg-primary/5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-3 py-2.5"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2 font-extrabold text-primary text-sm">
          <Bot className="h-4 w-4" /> Kanha (AI) requests
          {waiting.length > 0 && (
            <span className="rounded-full bg-destructive text-destructive-foreground text-[11px] px-2 py-0.5">{waiting.length} call karne hain</span>
          )}
        </span>
        {open ? <ChevronUp className="h-4 w-4 text-primary" /> : <ChevronDown className="h-4 w-4 text-primary" />}
      </button>

      {open && (
        <div className="px-3 pb-3 flex flex-col gap-2">
          <p className="text-[11px] text-muted-foreground">
            Laal "Staff chahiye" wale pehle dekho. Naye patient me bot ne sirf pasand li hai: call karke samay pakka karo (new case aam taur par 5 baje se pehle). Card tab tak yahan rahega jab tak aap "Ho gaya", "Pakka" ya "Cancel" na dabao.
          </p>
          {[...rows].sort((a, b) => Number(b.status === "NEW" && aiRequestKind(b.health_concern) === "STAFF") - Number(a.status === "NEW" && aiRequestKind(a.health_concern) === "STAFF")).map((r) => {
            const mobile = aiRequestCallMobile(r);
            const done = r.status !== "NEW";
            const kind = aiRequestKind(r.health_concern);
            return (
              <article
                key={r.id}
                className={cn(
                  "rounded-xl border bg-background p-3 flex flex-col gap-1.5",
                  r.status === "NEW" ? cn("border-l-4 border-l-destructive border-border", kind === "STAFF" && "bg-destructive/5") : "border-border opacity-80",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className={cn("inline-block rounded-full px-2 py-0.5 text-[10.5px] font-bold mb-1", KIND_STYLE[kind])}>
                      {AI_REQUEST_KIND_LABEL[kind]}
                    </span>
                    <div className="font-bold text-primary text-[14px]">
                      {r.patient_name || "Naam nahi diya"}
                      {r.patient_id && (
                        <Link to="/patient/$id" params={{ id: r.patient_id }} className="ml-2 text-[11px] font-semibold text-success underline">
                          purana patient
                        </Link>
                      )}
                    </div>
                    <div className="text-[11.5px] text-muted-foreground">
                      {mobile ? maskMobile(mobile) : "Mobile nahi"} · {ago(r.received_at)}
                      {r.patient_mobile && !/\d{10}/.test(r.patient_mobile.replace(/\D/g, "")) ? ` · "${r.patient_mobile}"` : ""}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold",
                      r.status === "NEW" ? "bg-destructive/15 text-destructive" : r.status === "CONFIRMED" || r.status === "DONE" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
                    )}
                  >
                    {r.status === "NEW" ? "Call baaki" : r.status === "CONFIRMED" ? "Pakka" : r.status === "DONE" ? "Ho gaya" : "Cancel"}
                  </span>
                </div>

                <dl className="grid grid-cols-[auto,1fr] gap-x-2 gap-y-0.5 text-[12.5px]">
                  {r.health_concern && (<><dt className="text-muted-foreground">Takleef</dt><dd className="font-semibold">{r.health_concern}</dd></>)}
                  {r.patient_for && (<><dt className="text-muted-foreground">Kiske liye</dt><dd>{r.patient_for}</dd></>)}
                  {r.since_when && (<><dt className="text-muted-foreground">Kab se</dt><dd>{r.since_when}</dd></>)}
                  {r.treatment_tried && (<><dt className="text-muted-foreground">Ilaj liya</dt><dd>{r.treatment_tried}</dd></>)}
                  {r.visit_mode && (<><dt className="text-muted-foreground">Milna</dt><dd>{r.visit_mode}{r.city ? ` · ${r.city}` : ""}</dd></>)}
                  {r.preferred_slot && (<><dt className="text-muted-foreground">Pasand ka samay</dt><dd className="font-bold text-primary">{r.preferred_slot}</dd></>)}
                </dl>
                {r.summary && <p className="text-[12px] bg-muted/50 rounded-lg px-2 py-1">🤖 {r.summary}</p>}
                {kind === "PAYMENT" && r.status === "NEW" && (
                  <p className="text-[12px] rounded-lg px-2 py-1 bg-accent/20 text-foreground">
                    ⚠️ Screenshot pe bharosa mat karo, purana bhi ho sakta hai. Bank / UPI app me date, amount aur UTR milao. Paisa sach me aaya ho tabhi "Ho gaya" dabao. Na mile to patient ko call karo.
                  </p>
                )}
                {done && (
                  <p className="text-[11px] text-muted-foreground">
                    {r.handled_by ? `${r.handled_by} · ` : ""}{r.handled_at ? ago(r.handled_at) : ""}{r.staff_note ? ` · ${r.staff_note}` : ""}
                  </p>
                )}

                <div className="flex flex-wrap gap-1.5 mt-0.5">
                  {mobile && (
                    <a href={`tel:${mobile}`} className="rounded-full border border-border bg-surface px-3 py-1.5 text-[12px] font-bold text-primary inline-flex items-center gap-1">
                      <PhoneCall className="h-3.5 w-3.5" /> Call
                    </a>
                  )}
                  {r.status === "NEW" && kind !== "NEW_PATIENT" && (
                    <button type="button" onClick={() => markDone(r)} className="rounded-full bg-primary text-primary-foreground px-3 py-1.5 text-[12px] font-bold inline-flex items-center gap-1">
                      <Check className="h-3.5 w-3.5" /> Ho gaya
                    </button>
                  )}
                  {r.status === "NEW" && (
                    <>
                      {kind === "NEW_PATIENT" && (
                        <button type="button" onClick={() => setConfirming(r)} className="rounded-full bg-primary text-primary-foreground px-3 py-1.5 text-[12px] font-bold inline-flex items-center gap-1">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Pakka karo
                        </button>
                      )}
                      <button type="button" onClick={() => cancel(r)} className="rounded-full border border-border bg-surface px-3 py-1.5 text-[12px] font-bold text-muted-foreground inline-flex items-center gap-1">
                        <XCircle className="h-3.5 w-3.5" /> Cancel
                      </button>
                    </>
                  )}
                  {r.status === "CONFIRMED" && r.appointment_id && (
                    <button type="button" onClick={() => openMove(r)} className="rounded-full border border-border bg-surface px-3 py-1.5 text-[12px] font-bold text-primary inline-flex items-center gap-1">
                      <CalendarClock className="h-3.5 w-3.5" /> Samay badlo
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {confirming && (
        <NewAppointmentModal
          initialType="NEW"
          initialLead={{
            name: confirming.patient_name || "",
            mobile: aiRequestCallMobile(confirming),
            branch: branchFromMode(confirming.visit_mode),
            reason: [
              "Kanha (AI)",
              confirming.health_concern,
              isOnline(confirming.visit_mode) ? "ONLINE" : null,
              confirming.preferred_slot ? `pasand: ${confirming.preferred_slot}` : null,
            ].filter(Boolean).join(" · ").slice(0, 300),
          }}
          onClose={() => setConfirming(null)}
          onAdded={async (info) => {
            const req = confirming;
            if (!info?.id) { toast.warning("Appointment bana, par request se jod nahi paaye. Request ko haath se Cancel/Pakka kar dena."); refresh(); return; }
            const res = await confirmAiBotRequest(req, { appointmentId: info.id, staffName: user?.name, note: `${info.date} ${info.time}` });
            if (!res.success) toast.error("Request update nahi hui: " + res.error);
            else toast.success("Pakka ho gaya. Patient ko samay aur payment bata dena.");
            refresh();
          }}
        />
      )}

      {moving && (
        <RescheduleModal
          appt={moving.appt}
          onClose={() => setMoving(null)}
          onRescheduled={(info) => {
            toast.success(`Naya samay ${info.date} ${info.time}. Patient ko zaroor batana.`);
            setMoving(null);
            refresh();
          }}
        />
      )}
    </section>
  );
}

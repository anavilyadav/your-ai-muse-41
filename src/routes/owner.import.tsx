import { createFileRoute } from "@tanstack/react-router";
import { DATA_EXPORTS_ENABLED } from "@/lib/exportPolicy";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Upload, Undo2, CheckCircle2, AlertTriangle, FileSpreadsheet, Download } from "lucide-react";
import { RoleShell, Badge } from "@/components/yhc/RoleShell";
import { AuthGate } from "@/components/yhc/AuthGate";
import { OWNER_NAV } from "./owner.index";
import { cn } from "@/lib/utils";
import {
  parseCSV,
  newImportBatchId,
  recordImportBatch,
  rollbackImportBatch,
  previewLeadsImport,
  commitLeadsImport,
  previewPatientsImport,
  commitPatientsImport,
  previewCardBackfill,
  commitCardBackfill,
  previewNoMobilePatientsImport,
  commitNoMobilePatientsImport,
  previewVisitHistoryImport,
  commitVisitHistoryImport,
  unmatchedVisitRowsToCSV,
  fetchImportBatches,
  fetchPatientsByIds,
  BRANCH_KEYS,
  branchLabel,
  type ImportLeadRow,
  type ImportPatientRow,
  type ImportVisitRow, systemIdLabel } from "@/lib/db";
import { useQuery, useQueryClient } from "@tanstack/react-query";

export const Route = createFileRoute("/owner/import")({
  head: () => ({ meta: [{ title: "Bulk Import — Owner" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AuthGate allow={["OWNER"]}>
      <ImportPage />
    </AuthGate>
  ),
});

type FieldDef = { key: string; label: string; required?: boolean };

const ALIASES: Record<string, string[]> = {
  name: ["name", "patient name", "full name", "patientname"],
  mobile: ["mobile", "phone", "contact", "mobile number", "phone number", "contact number", "mob", "phone no", "contact no", "contact no."],
  age: ["age"],
  gender: ["gender", "sex"],
  city: ["city", "area", "location"],
  // "category" removed 10 Aug 2026 — was colliding with the new, genuinely
  // separate `category` field below (Dr. Yadav's real master sheet has
  // both a DISEASE column and its own CATEGORY column, they're not the
  // same thing).
  primary_disease: ["disease", "primary disease", "complaint", "disease interest", "problem", "diagnosis"],
  branch: ["branch", "location", "clinic"],
  source: ["source", "lead source"],
  note: ["note", "notes", "remarks", "comments"],
  visit_date: ["visit date", "date", "timestamp", "reg date", "registration date", "visited on"],
  chief_complaint: ["complaint", "chief complaint", "diagnosis", "notes"],
  amount_charged: ["amount charged", "fee", "total fee", "bill amount", "charged", "charges"],
  amount_received: ["amount received", "paid", "amount paid", "received"],
  payment_mode: ["payment mode", "mode", "payment type", "mode of payment"],
  // Everything below added 10 Aug 2026 to match Dr. Yadav's real daily-entry
  // and master-sheet CSV column names exactly.
  address: ["address"],
  card_no: ["card no", "card number", "card no."],
  referred_by: ["referred by", "refered by", "reference"],
  email: ["email", "email address"],
  category: ["category"],
  patient_type: ["patient type"],
  patient_status: ["active status", "status"],
  foreign_patient_info: ["only for foreign patient", "foreign patient"],
  medicine: ["medicine"],
  duration: ["duration"],
  slip_no: ["slip no", "slip no.", "slip number"],
  due_date: ["due date"],
  details: ["details"],
  reminder_call: ["reminder call"],
};

function norm(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}
function guessColumn(headers: string[], field: string): number {
  const aliases = [field, ...(ALIASES[field] ?? [])].map(norm);
  for (let i = 0; i < headers.length; i++) {
    if (aliases.includes(norm(headers[i]))) return i;
  }
  return -1;
}

function useCSVImport(fields: FieldDef[]) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [dataRows, setDataRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, number>>({});

  const onFile = (file: File) => {
    // A CSV this large is almost certainly the wrong file selected by
    // mistake — FileReader would read the whole thing into memory as
    // text before parsing, which can hang the tab on a genuinely huge
    // file. 10MB is already tens of thousands of rows, far more than
    // any realistic clinic import.
    if (file.size > 10 * 1024 * 1024) {
      toast.error("File 10MB se badi hai — sahi CSV select kiya hai?");
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = String(e.target?.result ?? "");
      const rows = parseCSV(text);
      if (rows.length < 2) {
        toast.error("CSV mein data nahi mila (sirf header ya khaali file)");
        return;
      }
      const [head, ...rest] = rows;
      setHeaders(head);
      setDataRows(rest);
      setFileName(file.name);
      const guessed: Record<string, number> = {};
      fields.forEach((f) => { guessed[f.key] = guessColumn(head, f.key); });
      setMapping(guessed);
    };
    reader.onerror = () => toast.error("File padhne mein error aaya");
    reader.readAsText(file);
  };

  const mappedRows = useMemo(() => {
    return dataRows.map((row) => {
      const obj: Record<string, string> = {};
      fields.forEach((f) => {
        const idx = mapping[f.key];
        obj[f.key] = idx != null && idx >= 0 ? (row[idx] ?? "").trim() : "";
      });
      return obj;
    });
  }, [dataRows, mapping, fields]);

  const reset = () => { setFileName(null); setHeaders([]); setDataRows([]); setMapping({}); };

  return { fileName, headers, dataRows, mapping, setMapping, mappedRows, onFile, reset };
}

function FilePicker({ onFile, fileName }: { onFile: (f: File) => void; fileName: string | null }) {
  const id = useMemo(() => `csv-${Math.random().toString(36).slice(2)}`, []);
  return (
    <label
      htmlFor={id}
      className="w-full rounded-2xl border-2 border-dashed border-accent bg-accent/10 p-6 text-center flex flex-col items-center gap-2 cursor-pointer"
    >
      <input
        id={id}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }}
      />
      <FileSpreadsheet className="h-7 w-7 text-primary" />
      <div className="text-sm font-bold text-primary">{fileName ?? "CSV file chuno"}</div>
      <div className="text-[11px] text-muted-foreground">Tap to {fileName ? "replace" : "upload"}</div>
    </label>
  );
}

function ColumnMapper({
  fields, headers, mapping, setMapping,
}: {
  fields: FieldDef[]; headers: string[];
  mapping: Record<string, number>; setMapping: (m: Record<string, number>) => void;
}) {
  return (
    <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-2.5">
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Column mapping</div>
      {fields.map((f) => (
        <div key={f.key} className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-primary">
            {f.label}{f.required && <span className="text-destructive"> *</span>}
          </span>
          <select
            className="rounded-lg border border-border bg-background text-[12px] px-2 py-1.5 max-w-[55%]"
            value={mapping[f.key] ?? -1}
            onChange={(e) => setMapping({ ...mapping, [f.key]: Number(e.target.value) })}
          >
            <option value={-1}>— skip —</option>
            {headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
          </select>
        </div>
      ))}
    </div>
  );
}

function PreviewSummary({ valid, duplicates, invalid, extraLabel, extraCount, samples }: {
  valid: number; duplicates?: number; invalid?: number; extraLabel?: string; extraCount?: number; samples?: string[];
}) {
  return (
    <div className="rounded-2xl bg-surface border border-border p-3.5">
      <div className="grid grid-cols-3 gap-2 text-center">
        <div><div className="text-lg font-bold text-success">{valid}</div><div className="text-[10px] uppercase text-muted-foreground">Ready</div></div>
        {duplicates !== undefined && (
          <div><div className="text-lg font-bold text-accent-foreground">{duplicates}</div><div className="text-[10px] uppercase text-muted-foreground">Duplicate</div></div>
        )}
        {invalid !== undefined && (
          <div><div className="text-lg font-bold text-destructive">{invalid}</div><div className="text-[10px] uppercase text-muted-foreground">Invalid</div></div>
        )}
        {extraLabel && (
          <div><div className="text-lg font-bold text-destructive">{extraCount}</div><div className="text-[10px] uppercase text-muted-foreground">{extraLabel}</div></div>
        )}
      </div>
      {samples && samples.length > 0 && (
        <div className="mt-2.5 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-1 font-semibold text-destructive"><AlertTriangle className="h-3 w-3" /> Sample skipped rows</div>
          {samples.map((s, i) => <div key={i} className="mt-0.5">• {s}</div>)}
        </div>
      )}
    </div>
  );
}

const BRANCH_OPTIONS = BRANCH_KEYS;

function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div className="rounded-xl bg-surface border border-border p-3">
      <div className="flex justify-between text-[11px] text-muted-foreground mb-1.5">
        <span>{label}</span>
        <span>{done.toLocaleString("en-IN")} / {total.toLocaleString("en-IN")}</span>
      </div>
      <div className="h-2 rounded-full bg-muted overflow-hidden">
        <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function LeadsImportTab() {
  const fields: FieldDef[] = [
    { key: "name", label: "Name", required: true },
    { key: "mobile", label: "Mobile", required: true },
    { key: "source", label: "Source" },
    { key: "note", label: "Disease / note" },
  ];
  const csv = useCSVImport(fields);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewLeadsImport>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const runPreview = async () => {
    setBusy(true);
    try {
      const rows = csv.mappedRows as unknown as ImportLeadRow[];
      setPreview(await previewLeadsImport(rows));
    } catch (e: any) {
      toast.error("Preview fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); }
  };

  const doImport = async () => {
    if (!preview || !preview.valid.length) return;
    if (!window.confirm(`${preview.valid.length} leads import karein?`)) return;
    setBusy(true);
    setProgress({ done: 0, total: preview.valid.length });
    const batchId = newImportBatchId();
    try {
      const imported = await commitLeadsImport(preview.valid, batchId, (done, total) => setProgress({ done, total }));
      toast.success(`${imported} leads imported`);
      csv.reset(); setPreview(null);
      // Separate try/catch on purpose: the import above already succeeded
      // by this point — a failure here means only "Recent Imports"/Undo
      // couldn't be recorded for this batch, not that the leads weren't
      // actually imported. Used to be lumped into the same catch, which
      // could tell the Owner "Import fail" for an import that worked.
      try {
        await recordImportBatch({ batchId, type: "Leads", count: imported });
      } catch (e: any) {
        toast.warning("Leads import ho gaye, lekin 'Recent Imports' mein record nahi ho paaya: " + (e?.message ?? "unknown error"));
      }
    } catch (e: any) {
      toast.error("Import fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); setProgress(null); }
  };

  return (
    <div className="space-y-3">
      <FilePicker onFile={csv.onFile} fileName={csv.fileName} />
      {csv.headers.length > 0 && (
        <>
          <ColumnMapper fields={fields} headers={csv.headers} mapping={csv.mapping} setMapping={csv.setMapping} />
          <div className="text-[11px] text-muted-foreground px-1">{csv.dataRows.length} rows detected in file</div>
          <button disabled={busy} onClick={runPreview} className="w-full rounded-full bg-primary text-primary-foreground font-bold py-3 text-sm disabled:opacity-60">
            {busy ? "Checking…" : "Preview"}
          </button>
        </>
      )}
      {preview && (
        <>
          <PreviewSummary valid={preview.valid.length} duplicates={preview.duplicates} invalid={preview.invalid} samples={preview.invalidSamples} />
          {progress ? (
            <ProgressBar done={progress.done} total={progress.total} label="Importing leads…" />
          ) : (
            <button disabled={busy || !preview.valid.length} onClick={doImport} className="w-full rounded-full bg-success text-success-foreground font-bold py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60">
              <CheckCircle2 className="h-4 w-4" /> Import {preview.valid.length} leads
            </button>
          )}
        </>
      )}
    </div>
  );
}

function PatientsImportTab() {
  const fields: FieldDef[] = [
    { key: "name", label: "Name", required: true },
    { key: "mobile", label: "Mobile", required: true },
    { key: "age", label: "Age" },
    { key: "gender", label: "Gender" },
    { key: "city", label: "City" },
    { key: "address", label: "Address" },
    { key: "primary_disease", label: "Disease" },
    { key: "card_no", label: "Card No. (e.g. B-01-01)" },
    { key: "referred_by", label: "Referred by" },
    { key: "email", label: "Email address" },
    { key: "category", label: "Category" },
    { key: "patient_type", label: "Patient type" },
    { key: "patient_status", label: "Active status" },
    { key: "foreign_patient_info", label: "Foreign patient info" },
    { key: "branch", label: "Branch (per-row, optional)" },
  ];
  const csv = useCSVImport(fields);
  const [defaultBranch, setDefaultBranch] = useState<(typeof BRANCH_OPTIONS)[number]>("BAJAJ_NAGAR");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewPatientsImport>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failedRows, setFailedRows] = useState<{ name: string; mobile: string; reason: string }[]>([]);
  const [showFailedRows, setShowFailedRows] = useState(false);

  const runPreview = async () => {
    setBusy(true);
    try {
      const rows = csv.mappedRows as unknown as ImportPatientRow[];
      setPreview(await previewPatientsImport(rows, defaultBranch));
    } catch (e: any) {
      toast.error("Preview fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); }
  };

  const doImport = async () => {
    if (!preview || !preview.valid.length) return;
    if (!window.confirm(`${preview.valid.length} patients import karein? Har ek ko WhatsApp consent OFF milega (fresh consent lena hoga).`)) return;
    setBusy(true);
    setProgress({ done: 0, total: preview.valid.length });
    const batchId = newImportBatchId();
    try {
      const { imported, failed } = await commitPatientsImport(preview.valid, batchId, (done, total) => setProgress({ done, total }));
      if (failed.length > 0) {
        toast.warning(`${imported} patients imported, ${failed.length} rows fail hui (neeche list dekho) — inhe manually theek karke dobara try karo`);
        setFailedRows(failed);
        setShowFailedRows(true);
      } else {
        toast.success(`${imported} patients imported`);
        setFailedRows([]);
      }
      csv.reset(); setPreview(null);
      try {
        await recordImportBatch({ batchId, type: "Patients", count: imported });
      } catch (e: any) {
        toast.warning("Patients import ho gaye, lekin 'Recent Imports' mein record nahi ho paaya: " + (e?.message ?? "unknown error"));
      }
    } catch (e: any) {
      toast.error("Import fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); setProgress(null); }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-surface border border-border p-3.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">Default branch</div>
        <div className="flex gap-2">
          {BRANCH_OPTIONS.map((b) => (
            <button key={b} onClick={() => setDefaultBranch(b)} className={cn("flex-1 rounded-full border py-2 text-[12px] font-bold", defaultBranch === b ? "bg-primary text-primary-foreground border-primary" : "bg-background text-primary border-border")}>
              {branchLabel(b)}
            </button>
          ))}
        </div>
        <div className="text-[11px] text-muted-foreground mt-2">Used for every row unless the CSV has its own Branch column mapped.</div>
      </div>
      <FilePicker onFile={csv.onFile} fileName={csv.fileName} />
      {csv.headers.length > 0 && (
        <>
          <ColumnMapper fields={fields} headers={csv.headers} mapping={csv.mapping} setMapping={csv.setMapping} />
          <div className="text-[11px] text-muted-foreground px-1">{csv.dataRows.length} rows detected in file</div>
          <button disabled={busy} onClick={runPreview} className="w-full rounded-full bg-primary text-primary-foreground font-bold py-3 text-sm disabled:opacity-60">
            {busy ? "Checking…" : "Preview"}
          </button>
        </>
      )}
      {preview && (
        <>
          <PreviewSummary valid={preview.valid.length} duplicates={preview.duplicates} invalid={preview.invalid} samples={preview.invalidSamples} />
          {progress ? (
            <ProgressBar done={progress.done} total={progress.total} label="Importing patients…" />
          ) : (
            <button disabled={busy || !preview.valid.length} onClick={doImport} className="w-full rounded-full bg-success text-success-foreground font-bold py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60">
              <CheckCircle2 className="h-4 w-4" /> Import {preview.valid.length} patients
            </button>
          )}
        </>
      )}
      {failedRows.length > 0 && (
        <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3">
          <button onClick={() => setShowFailedRows((v) => !v)} className="w-full flex items-center justify-between text-[12px] font-bold text-destructive">
            <span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {failedRows.length} rows import nahi hui</span>
            <span>{showFailedRows ? "Hide" : "Show"}</span>
          </button>
          {showFailedRows && (
            <ul className="mt-2 space-y-1.5">
              {failedRows.map((r, i) => (
                <li key={i} className="text-[12px] text-primary">
                  <span className="font-semibold">{r.name || "(no name)"}</span> — {r.mobile || "(no mobile)"}
                  <div className="text-[11px] text-destructive">{r.reason}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function VisitHistoryImportTab() {
  const fields: FieldDef[] = [
    { key: "mobile", label: "Mobile (to match patient)", required: true },
    { key: "name", label: "Patient name (fallback match if mobile doesn't match)" },
    { key: "card_no", label: "Card No. (2nd fallback match, e.g. K-04-39)" },
    { key: "visit_date", label: "Visit date (YYYY-MM-DD)", required: true },
    { key: "chief_complaint", label: "Complaint / diagnosis" },
    { key: "amount_charged", label: "Amount charged" },
    { key: "amount_received", label: "Amount received" },
    { key: "payment_mode", label: "Payment mode" },
    { key: "branch", label: "Clinic (per-row, optional)" },
    { key: "medicine", label: "Medicine" },
    { key: "duration", label: "Duration" },
    { key: "slip_no", label: "Slip No." },
    { key: "due_date", label: "Due date (agar future date hai to ek follow-up call bhi ban jayegi)" },
    { key: "details", label: "Details (advance/due)" },
    { key: "reminder_call", label: "Reminder call" },
  ];
  const csv = useCSVImport(fields);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewVisitHistoryImport>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [failedPatients, setFailedPatients] = useState<{ id: string; name: string; patient_code: string | null }[]>([]);
  const [showFailed, setShowFailed] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; phase: "new_patients" | "visits" | "totals" } | null>(null);
  const [failedRows, setFailedRows] = useState<{ mobile: string; visit_date: string; reason: string }[]>([]);
  const [showFailedRows, setShowFailedRows] = useState(false);
  const [openBreakdown, setOpenBreakdown] = useState<"malformed" | "notfound" | "ambiguous" | "date" | "cardconflict" | null>(null);

  const runPreview = async () => {
    setBusy(true);
    try {
      const rows = csv.mappedRows as unknown as ImportVisitRow[];
      setPreview(await previewVisitHistoryImport(rows));
    } catch (e: any) {
      toast.error("Preview fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); }
  };

  const downloadUnmatched = () => {
    if (!preview || preview.unmatchedRows.length === 0) return;
    const csvText = unmatchedVisitRowsToCSV(preview.unmatchedRows);
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `visit_history_unmatched_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const doImport = async () => {
    if (!preview || !preview.valid.length) return;
    if (!window.confirm(`${preview.valid.length} visit records import karein? Patient ki lifetime revenue/visits automatically update hongi.`)) return;
    setBusy(true);
    setProgress({ done: 0, total: preview.valid.length, phase: "visits" });
    const batchId = newImportBatchId();
    try {
      const res = await commitVisitHistoryImport(preview.valid, batchId, (done, total, phase) => setProgress({ done, total, phase }));
      const followupNote = res.followupsCreated > 0 ? ` — ${res.followupsCreated} follow-up calls bhi bani (future due dates se)` : "";
      const newPatientNote = res.newPatientsCreated > 0 ? ` — ${res.newPatientsCreated} naye patients bhi bane (card number se, master mein nahi the)` : "";
      const rowFailCount = res.visitsFailed.length + res.paymentsFailed.length;
      if (res.splitsFailed.length > 0) {
        toast.warning(`Payment mode breakdown (Cash/UPI/Card) kuch rows ke liye save nahi hui — Reports pe total sahi hoga lekin mode-wise split thoda kam dikh sakta hai. Owner Health page pe detail hai.`);
      }
      if (rowFailCount > 0) {
        toast.warning(`${res.visitsImported} visits, ${res.paymentsImported} payments imported${newPatientNote}${followupNote} — ${rowFailCount} rows fail hui (neeche list dekho)`);
        setFailedRows([...res.visitsFailed, ...res.paymentsFailed]);
        setShowFailedRows(true);
      } else {
        toast.success(`${res.visitsImported} visits, ${res.paymentsImported} payments imported — ${res.patientsUpdated} patients ki totals update hui${newPatientNote}${followupNote}`);
        setFailedRows([]);
      }
      try {
        await recordImportBatch({ batchId, type: "Visit History", count: res.visitsImported });
      } catch (e: any) {
        toast.warning("Visit history import ho gayi, lekin 'Recent Imports' mein record nahi ho paaya: " + (e?.message ?? "unknown error"));
      }
      if (res.totalsFailedFor.length > 0) {
        toast.error(`${res.totalsFailedFor.length} patients ki totals update NAHI hui (visits/payments phir bhi import ho gaye) — neeche list dekho`);
        setFailedPatients(await fetchPatientsByIds(res.totalsFailedFor));
        setShowFailed(true);
      } else {
        setFailedPatients([]);
      }
      csv.reset(); setPreview(null);
    } catch (e: any) {
      toast.error("Import fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); setProgress(null); }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-accent/20 border border-accent/40 p-3 text-[12px] text-primary">
        Yeh Patients import ke <b>baad</b> chalao — mobile se match karke patient dhoonda jaata hai. Mobile match nahi mila toh row "unmatched" mein chala jaayega.
      </div>
      <FilePicker onFile={csv.onFile} fileName={csv.fileName} />
      {csv.headers.length > 0 && (
        <>
          <ColumnMapper fields={fields} headers={csv.headers} mapping={csv.mapping} setMapping={csv.setMapping} />
          <div className="text-[11px] text-muted-foreground px-1">{csv.dataRows.length} rows detected in file</div>
          <button disabled={busy} onClick={runPreview} className="w-full rounded-full bg-primary text-primary-foreground font-bold py-3 text-sm disabled:opacity-60">
            {busy ? "Checking…" : "Preview"}
          </button>
        </>
      )}
      {preview && (
        <>
          <PreviewSummary valid={preview.valid.length} extraLabel="Unmatched" extraCount={preview.unmatched} />
          {preview.alreadyImported > 0 && (
            <div className="rounded-xl bg-accent/20 border border-accent/40 p-3 text-[12px] text-primary">
              {preview.alreadyImported} rows is patient + date ke liye pehle hi import ho chuki hain — dobara import nahi hongi (safe hai, skip ho jaayengi).
            </div>
          )}
          {preview.nameMatched > 0 && (
            <div className="rounded-xl bg-success/10 border border-success/30 p-3 text-[12px] text-success">
              {preview.nameMatched} rows mobile match nahi hui, lekin naam se (unique match) recover ho gayi.
            </div>
          )}
          {preview.cardMatched > 0 && (
            <div className="rounded-xl bg-success/10 border border-success/30 p-3 text-[12px] text-success">
              {preview.cardMatched} rows mobile/naam se match nahi hui, lekin card number se (unique match) recover ho gayi.
            </div>
          )}
          {preview.newPatientsToCreate > 0 && (
            <div className="rounded-xl bg-success/10 border border-success/30 p-3 text-[12px] text-success">
              {preview.newPatientViaCard} rows ke liye patient master mein nahi mila, lekin unka card number naya/unique hai — import karne par {preview.newPatientsToCreate} naye patient master mein bhi ban jayenge (name+mobile+card se).
            </div>
          )}
          {preview.sharedPlaceholderMobiles > 0 && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-[12px] text-amber-700">
              {preview.sharedPlaceholderMobiles} mobile numbers Patients master mein 2+ patients ke naam pe hain (jaise "number nahi mila" placeholder). In numbers se mobile-match jaan-bujhkar skip kiya gaya hai — galat patient se jud jaane se bachne ke liye — is sheet ki in rows ke liye naam ya card number se match try hoga.
            </div>
          )}
          {preview.unmatched > 0 && (
            <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Unmatched ki wajah (breakdown)</div>
                {DATA_EXPORTS_ENABLED && (
                <button onClick={downloadUnmatched} className="inline-flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground text-[11px] font-bold px-3 py-1.5">
                  <Download className="h-3.5 w-3.5" /> Poori list CSV mein download karo
                </button>
                )}
              </div>
              {[
                { key: "malformed" as const, label: "Mobile column sahi nahi map hui / khaali", count: preview.malformedMobile, samples: preview.malformedMobileSamples, hint: "Agar yeh count bada hai, toh upar 'Column mapping' mein Mobile field dobara check karo — shayad galat column map ho gaya." },
                { key: "notfound" as const, label: "10-digit mobile hai, lekin koi patient nahi mila (naam se bhi nahi)", count: preview.mobileNotFound, samples: preview.mobileNotFoundSamples, hint: "Yeh patient Patients import mein nahi aaya — ya toh wo miss ho gaya (dobara Patients import karo), ya is sheet mein naam bhi alag likha hai. Agar card number column mapped hai to naya patient auto-create bhi ho sakta hai (upar dekho) — agar phir bhi yahan hai, matlab card number bhi khaali/malformed hai." },
                { key: "ambiguous" as const, label: "Mobile match nahi hui, naam se kai patients milte hain", count: preview.ambiguousName, samples: preview.ambiguousNameSamples, hint: "Ek se zyada patient ka same naam hai — kaunsa sahi hai pata nahi chal saka, isliye safe rehne ke liye skip kiya. In rows ko manually check karke unka sahi mobile number sheet mein daalo, phir dobara import karo." },
                { key: "cardconflict" as const, label: "Naya patient lagta hai, lekin card/naam confirm nahi ho paaya", count: preview.cardNameConflict, samples: preview.cardNameConflictSamples, hint: "Do wajah ho sakti hain: (1) isi card number ki rows mein alag-alag naam hain, ya (2) isi mobile number pe ek jaisa/milta-julta naam alag-alag naye card number se mil raha hai — jaise card likhte waqt ek letter ya digit galat ban gaya ho. Safe rehne ke liye naya patient auto-create nahi kiya. Sheet mein card number check karo, sahi karke dobara upload karo." },
                { key: "date" as const, label: "Patient mila, lekin date samajh nahi aayi", count: preview.badDate, samples: preview.badDateSamples, hint: "Visit date column ka format check karo (DD/MM/YYYY ya YYYY-MM-DD expected)." },
              ].filter((b) => b.count > 0).map((b) => (
                <div key={b.key} className="rounded-xl bg-background border border-border p-2.5">
                  <button onClick={() => setOpenBreakdown((v) => (v === b.key ? null : b.key))} className="w-full flex items-center justify-between text-[12px] font-bold text-primary">
                    <span>{b.label}</span>
                    <span className="text-destructive">{b.count}</span>
                  </button>
                  {openBreakdown === b.key && (
                    <div className="mt-2">
                      <div className="text-[11px] text-muted-foreground mb-1.5">{b.hint}</div>
                      {b.samples.map((s, i) => <div key={i} className="text-[11px] text-primary">• {s}</div>)}
                      {b.count > b.samples.length && <div className="text-[11px] text-muted-foreground mt-1">...aur {b.count - b.samples.length} aur</div>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {progress ? (
            <ProgressBar
              done={progress.done}
              total={progress.total}
              label={
                progress.phase === "new_patients"
                  ? "Naye patients ban rahe hain…"
                  : progress.phase === "visits"
                  ? "Importing visits/payments…"
                  : "Updating patient totals…"
              }
            />
          ) : (
            <button disabled={busy || !preview.valid.length} onClick={doImport} className="w-full rounded-full bg-success text-success-foreground font-bold py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60">
              <CheckCircle2 className="h-4 w-4" /> Import {preview.valid.length} visits
            </button>
          )}
        </>
      )}
      {failedRows.length > 0 && (
        <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3">
          <button onClick={() => setShowFailedRows((v) => !v)} className="w-full flex items-center justify-between text-[12px] font-bold text-destructive">
            <span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {failedRows.length} rows import nahi hui</span>
            <span>{showFailedRows ? "Hide" : "Show"}</span>
          </button>
          {showFailedRows && (
            <ul className="mt-2 space-y-1.5">
              {failedRows.map((r, i) => (
                <li key={i} className="text-[12px] text-primary">
                  <span className="font-semibold">{r.mobile || "(no mobile)"}</span> — {r.visit_date || "(no date)"}
                  <div className="text-[11px] text-destructive">{r.reason}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {failedPatients.length > 0 && (
        <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3">
          <button onClick={() => setShowFailed((v) => !v)} className="w-full flex items-center justify-between text-[12px] font-bold text-destructive">
            <span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {failedPatients.length} patients need manual verification</span>
            <span>{showFailed ? "Hide" : "Show"}</span>
          </button>
          {showFailed && (
            <ul className="mt-2 space-y-1">
              {failedPatients.map((p) => (
                <li key={p.id} className="text-[12px] text-primary">
                  {p.name} {p.patient_code && <span className="text-muted-foreground">({systemIdLabel(p.patient_code)})</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function RecentBatches() {
  const qc = useQueryClient();
  const { data, isError, error, refetch } = useQuery({ queryKey: ["import-batches"], queryFn: fetchImportBatches });
  const [undoing, setUndoing] = useState<string | null>(null);

  const undo = async (batchId: string) => {
    if (!window.confirm("Is poore import ko undo karein? Sirf isi batch ke rows delete honge, kuch aur touch nahi hoga.")) return;
    setUndoing(batchId);
    try {
      const res = await rollbackImportBatch(batchId);
      toast.success(`Undo ho gaya — ${res.patients} patients, ${res.leads} leads, ${res.visits} visits, ${res.payments} payments hataye`);
      qc.invalidateQueries({ queryKey: ["import-batches"] });
    } catch (e: any) {
      toast.error("Undo fail: " + (e?.message ?? "unknown error"));
    } finally { setUndoing(null); }
  };

  if (isError) {
    return (
      <div className="mt-5 rounded-xl bg-destructive/10 border border-destructive/30 p-3">
        <div className="text-[12px] font-bold text-destructive">Recent imports load nahi hui: {(error as any)?.message ?? "unknown error"}</div>
        <button onClick={() => refetch()} className="mt-1.5 text-[11px] font-bold text-primary underline">Dobara try karo</button>
      </div>
    );
  }
  if (!data || data.length === 0) return null;

  return (
    <div className="mt-5">
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2 px-1">Recent imports</div>
      <ul className="space-y-2">
        {data.map((b) => (
          <li key={b.batchId} className="rounded-xl bg-surface border border-border p-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[13px] font-bold text-primary flex items-center gap-1.5">
                {b.type} <Badge tone="primary">{b.count}</Badge>
              </div>
              <div className="text-[11px] text-muted-foreground">{new Date(b.date).toLocaleString("en-IN")}</div>
            </div>
            <button
              disabled={undoing === b.batchId}
              onClick={() => undo(b.batchId)}
              className="shrink-0 rounded-full bg-destructive/10 text-destructive text-[11px] font-bold px-3 py-1.5 inline-flex items-center gap-1 disabled:opacity-60"
            >
              <Undo2 className="h-3.5 w-3.5" /> {undoing === b.batchId ? "…" : "Undo"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Card Backfill (25 Sep 2026, master-sheet reconciliation) — for patients
// who already exist (imported fine on name/mobile) but whose card number
// never parsed (old twin-card-suffix format like "B-01-07A"), so their
// card_series/register/number sit NULL and card-number search can never
// find them. Same CSV, same column mapping as Patients import — this just
// UPDATEs the 3 card columns on an already-existing, still-blank-card row
// instead of inserting a new one.
function CardBackfillTab() {
  const fields: FieldDef[] = [
    { key: "name", label: "Name", required: true },
    { key: "mobile", label: "Mobile", required: true },
    { key: "card_no", label: "Card No. (e.g. B-01-07A)", required: true },
  ];
  const csv = useCSVImport(fields);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewCardBackfill>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failedRows, setFailedRows] = useState<{ name: string; mobile: string; reason: string }[]>([]);
  const [showFailedRows, setShowFailedRows] = useState(false);

  const runPreview = async () => {
    setBusy(true);
    try {
      const rows = csv.mappedRows as unknown as ImportPatientRow[];
      setPreview(await previewCardBackfill(rows));
    } catch (e: any) {
      toast.error("Preview fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); }
  };

  const doBackfill = async () => {
    if (!preview || !preview.valid.length) return;
    if (!window.confirm(`${preview.valid.length} existing patients ka card number bharein? Naya patient nahi banega, sirf card number update hoga.`)) return;
    setBusy(true);
    setProgress({ done: 0, total: preview.valid.length });
    try {
      const { updated, failed } = await commitCardBackfill(preview.valid, (done, total) => setProgress({ done, total }));
      if (failed.length > 0) {
        toast.warning(`${updated} patients ka card number bhar gaya, ${failed.length} rows fail hui (neeche list dekho)`);
        setFailedRows(failed);
        setShowFailedRows(true);
      } else {
        toast.success(`${updated} patients ka card number bhar gaya`);
        setFailedRows([]);
      }
      csv.reset(); setPreview(null);
    } catch (e: any) {
      toast.error("Backfill fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); setProgress(null); }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-accent/10 text-accent-foreground p-3.5 text-[12px]">
        Ye sirf un patients ko dhoondhta hai jo already app mein hai lekin unka card number khaali hai — koi naya patient nahi banega. Wahi master-sheet CSV re-upload karo.
      </div>
      <FilePicker onFile={csv.onFile} fileName={csv.fileName} />
      {csv.headers.length > 0 && (
        <>
          <ColumnMapper fields={fields} headers={csv.headers} mapping={csv.mapping} setMapping={csv.setMapping} />
          <div className="text-[11px] text-muted-foreground px-1">{csv.dataRows.length} rows detected in file</div>
          <button disabled={busy} onClick={runPreview} className="w-full rounded-full bg-primary text-primary-foreground font-bold py-3 text-sm disabled:opacity-60">
            {busy ? "Checking…" : "Preview"}
          </button>
        </>
      )}
      {preview && (
        <>
          <div className="rounded-2xl bg-surface border border-border p-3.5">
            <div className="grid grid-cols-5 gap-2 text-center">
              <div><div className="text-lg font-bold text-success">{preview.valid.length}</div><div className="text-[10px] uppercase text-muted-foreground">Bharega</div></div>
              <div><div className="text-lg font-bold text-accent-foreground">{preview.alreadyHasCard}</div><div className="text-[10px] uppercase text-muted-foreground">Already hai</div></div>
              <div><div className="text-lg font-bold text-destructive">{preview.noMatch}</div><div className="text-[10px] uppercase text-muted-foreground">Match nahi</div></div>
              <div><div className="text-lg font-bold text-destructive">{preview.ambiguous}</div><div className="text-[10px] uppercase text-muted-foreground">Confusing</div></div>
              <div><div className="text-lg font-bold text-destructive">{preview.cardConflict}</div><div className="text-[10px] uppercase text-muted-foreground">Card clash</div></div>
            </div>
            {preview.ambiguousSamples.length > 0 && (
              <div className="mt-2.5 text-[11px] text-muted-foreground">
                <div className="flex items-center gap-1 font-semibold text-destructive"><AlertTriangle className="h-3 w-3" /> Manually check karo (naam match nahi mila)</div>
                {preview.ambiguousSamples.map((s, i) => <div key={i} className="mt-0.5">• {s}</div>)}
              </div>
            )}
            {preview.cardConflictSamples.length > 0 && (
              <div className="mt-2.5 text-[11px] text-muted-foreground">
                <div className="flex items-center gap-1 font-semibold text-destructive"><AlertTriangle className="h-3 w-3" /> Card kisi aur patient ke paas already hai</div>
                {preview.cardConflictSamples.map((s, i) => <div key={i} className="mt-0.5">• {s}</div>)}
              </div>
            )}
          </div>
          {progress ? (
            <ProgressBar done={progress.done} total={progress.total} label="Card number bhar rahe hai…" />
          ) : (
            <button disabled={busy || !preview.valid.length} onClick={doBackfill} className="w-full rounded-full bg-success text-success-foreground font-bold py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60">
              <CheckCircle2 className="h-4 w-4" /> {preview.valid.length} patients ka card bharo
            </button>
          )}
        </>
      )}
      {failedRows.length > 0 && (
        <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3">
          <button onClick={() => setShowFailedRows((v) => !v)} className="w-full flex items-center justify-between text-[12px] font-bold text-destructive">
            <span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {failedRows.length} rows fail hui</span>
            <span>{showFailedRows ? "Hide" : "Show"}</span>
          </button>
          {showFailedRows && (
            <ul className="mt-2 space-y-1.5">
              {failedRows.map((r, i) => (
                <li key={i} className="text-[12px] text-primary">
                  <span className="font-semibold">{r.name || "(no name)"}</span> — {r.mobile || "(no mobile)"}
                  <div className="text-[11px] text-destructive">{r.reason}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// No Mobile (25 Sep 2026, master-sheet reconciliation) — for the master-
// sheet rows where no mobile could be found anywhere (not on the sheet
// itself, not in the daily visit-history sheet's card-number cross-check
// either). Dr. Yadav explicitly did NOT want these skipped: card number
// becomes the identity key instead of mobile, they import as real,
// searchable patients with mobile left blank — the existing Data Quality
// system (Owner report + inline banner) already flags/lists any patient
// with a missing mobile, so no separate tracking screen was needed here.
function NoMobileImportTab() {
  const fields: FieldDef[] = [
    { key: "name", label: "Name", required: true },
    { key: "card_no", label: "Card No. (e.g. B-01-06)", required: true },
    // Optional, not required — but mapped so the preview can actually see
    // it and reject a row that turns out to have a real mobile after all
    // (see previewNoMobilePatientsImport's hasMobileSkipped check).
    { key: "mobile", label: "Mobile (agar column hai to map karo)" },
    { key: "age", label: "Age" },
    { key: "primary_disease", label: "Disease" },
    { key: "address", label: "Address" },
    { key: "referred_by", label: "Referred by" },
    { key: "category", label: "Category" },
    { key: "patient_type", label: "Patient type" },
    { key: "foreign_patient_info", label: "Foreign patient info" },
    { key: "branch", label: "Branch (per-row, optional)" },
  ];
  const csv = useCSVImport(fields);
  const [defaultBranch, setDefaultBranch] = useState<(typeof BRANCH_OPTIONS)[number]>("BAJAJ_NAGAR");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewNoMobilePatientsImport>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failedRows, setFailedRows] = useState<{ name: string; card_no: string; reason: string }[]>([]);
  const [showFailedRows, setShowFailedRows] = useState(false);

  const runPreview = async () => {
    setBusy(true);
    try {
      const rows = csv.mappedRows as unknown as ImportPatientRow[];
      setPreview(await previewNoMobilePatientsImport(rows, defaultBranch));
    } catch (e: any) {
      toast.error("Preview fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); }
  };

  const doImport = async () => {
    if (!preview || !preview.valid.length) return;
    if (!window.confirm(`${preview.valid.length} patients bina mobile ke import karein? Card number + naam se save hoga, mobile khaali rahega jab tak bhara na jaaye.`)) return;
    setBusy(true);
    setProgress({ done: 0, total: preview.valid.length });
    const batchId = newImportBatchId();
    try {
      const { imported, failed } = await commitNoMobilePatientsImport(preview.valid, batchId, (done, total) => setProgress({ done, total }));
      if (failed.length > 0) {
        toast.warning(`${imported} patients imported, ${failed.length} rows fail hui (neeche list dekho)`);
        setFailedRows(failed);
        setShowFailedRows(true);
      } else {
        toast.success(`${imported} patients imported — sab "Data Quality" mein missing-mobile ke saath dikhenge`);
        setFailedRows([]);
      }
      csv.reset(); setPreview(null);
      try {
        await recordImportBatch({ batchId, type: "No Mobile Patients", count: imported });
      } catch (e: any) {
        toast.warning("Import ho gaye, lekin 'Recent Imports' mein record nahi ho paaya: " + (e?.message ?? "unknown error"));
      }
    } catch (e: any) {
      toast.error("Import fail: " + (e?.message ?? "unknown error"));
    } finally { setBusy(false); setProgress(null); }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-accent/10 text-accent-foreground p-3.5 text-[12px]">
        Sirf un rows ke liye jinka mobile kahi bhi nahi mila — card number + naam se save hoga. Mobile khaali rahega, "Data Quality" report aur patient ki apni profile pe hamesha "mobile missing" dikhega jab tak koi bhar na de.
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">Default branch</div>
        <div className="flex gap-2">
          {BRANCH_OPTIONS.map((b) => (
            <button key={b} onClick={() => setDefaultBranch(b)} className={cn("flex-1 rounded-full border py-2 text-[12px] font-bold", defaultBranch === b ? "bg-primary text-primary-foreground border-primary" : "bg-background text-primary border-border")}>
              {branchLabel(b)}
            </button>
          ))}
        </div>
      </div>
      <FilePicker onFile={csv.onFile} fileName={csv.fileName} />
      {csv.headers.length > 0 && (
        <>
          <ColumnMapper fields={fields} headers={csv.headers} mapping={csv.mapping} setMapping={csv.setMapping} />
          <div className="text-[11px] text-muted-foreground px-1">{csv.dataRows.length} rows detected in file</div>
          <button disabled={busy} onClick={runPreview} className="w-full rounded-full bg-primary text-primary-foreground font-bold py-3 text-sm disabled:opacity-60">
            {busy ? "Checking…" : "Preview"}
          </button>
        </>
      )}
      {preview && (
        <>
          <PreviewSummary valid={preview.valid.length} duplicates={preview.duplicateCard} invalid={preview.invalid} samples={preview.invalidSamples} />
          {preview.hasMobileSkipped > 0 && (
            <div className="rounded-xl bg-accent/10 border border-accent/30 p-3 text-[11px] text-accent-foreground">
              <div className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-3.5 w-3.5" /> {preview.hasMobileSkipped} rows ka real mobile hai — yaha skip kiya</div>
              <div className="mt-1 text-muted-foreground">Ye "Patients" tab se import karo, wahi mobile ka ghar hai.</div>
              {preview.hasMobileSamples.map((s, i) => <div key={i} className="mt-0.5">• {s}</div>)}
            </div>
          )}
          {progress ? (
            <ProgressBar done={progress.done} total={progress.total} label="Importing…" />
          ) : (
            <button disabled={busy || !preview.valid.length} onClick={doImport} className="w-full rounded-full bg-success text-success-foreground font-bold py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60">
              <CheckCircle2 className="h-4 w-4" /> Import {preview.valid.length} patients (no mobile)
            </button>
          )}
        </>
      )}
      {failedRows.length > 0 && (
        <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3">
          <button onClick={() => setShowFailedRows((v) => !v)} className="w-full flex items-center justify-between text-[12px] font-bold text-destructive">
            <span className="inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {failedRows.length} rows import nahi hui</span>
            <span>{showFailedRows ? "Hide" : "Show"}</span>
          </button>
          {showFailedRows && (
            <ul className="mt-2 space-y-1.5">
              {failedRows.map((r, i) => (
                <li key={i} className="text-[12px] text-primary">
                  <span className="font-semibold">{r.name || "(no name)"}</span> — {r.card_no || "(no card)"}
                  <div className="text-[11px] text-destructive">{r.reason}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const TABS = ["Leads", "Patients", "Card Backfill", "No Mobile", "Visit History"] as const;

function ImportPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Leads");

  return (
    <RoleShell wide title="Bulk Import" subtitle="Old data + leads" nav={OWNER_NAV}>
      <div className="rounded-2xl bg-primary text-primary-foreground p-3.5 flex items-start gap-2 mb-3">
        <Upload className="h-4 w-4 mt-0.5 shrink-0" />
        <span className="text-[12px]">Har import pehle sirf preview karta hai (kuch likhta nahi). Commit karne ke baad bhi "Undo" se poora batch turant wapas ho sakta hai.</span>
      </div>

      <div className="flex gap-1.5 mb-3 rounded-full bg-muted p-1">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn("flex-1 rounded-full py-2 text-[12px] font-bold transition", tab === t ? "bg-surface text-primary shadow-sm" : "text-muted-foreground")}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "Leads" && <LeadsImportTab />}
      {tab === "Patients" && <PatientsImportTab />}
      {tab === "Card Backfill" && <CardBackfillTab />}
      {tab === "No Mobile" && <NoMobileImportTab />}
      {tab === "Visit History" && <VisitHistoryImportTab />}

      <RecentBatches />
    </RoleShell>
  );
}

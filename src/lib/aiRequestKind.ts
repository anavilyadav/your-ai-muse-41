/**
 * What kind of Kanha (AI) request a row is (17 Dec 2026). Kanha no longer
 * hands chats to a human; it pushes a request whose health_concern starts
 * with a marker the bot is told to use:
 *   "Staff chahiye: <reason>"   -> the patient needs a person
 *   "Follow-up <card>"          -> an existing patient (card number)
 *   "Payment done - verify"     -> patient says they paid / sent a screenshot
 * Anything else is a new-patient appointment request.
 */
export type AiRequestKind = "STAFF" | "FOLLOWUP" | "PAYMENT" | "NEW_PATIENT";

export function aiRequestKind(healthConcern: string | null | undefined): AiRequestKind {
  const t = (healthConcern ?? "").trim().toLowerCase();
  if (t.startsWith("staff chahiye") || t.startsWith("staff:")) return "STAFF";
  if (t.startsWith("payment done") || t.startsWith("payment ho gaya")) return "PAYMENT";
  if (t.startsWith("follow-up") || t.startsWith("follow up") || t.startsWith("followup")) return "FOLLOWUP";
  return "NEW_PATIENT";
}

export const AI_REQUEST_KIND_LABEL: Record<AiRequestKind, string> = {
  STAFF: "Staff chahiye",
  FOLLOWUP: "Purana patient (follow-up)",
  PAYMENT: "Payment check karo",
  NEW_PATIENT: "Naya patient",
};

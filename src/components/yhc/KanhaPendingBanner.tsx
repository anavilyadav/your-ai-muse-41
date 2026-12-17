// Kanha (AI) requests waiting for staff, shown outside the Leads page so
// nothing is missed (Dr. Yadav, 17 Dec 2026: "jab tak close na kre tab tak
// dikhta rahe app me"). Hidden when nothing is open or the read fails
// (roles without access to ai_bot_requests simply see nothing).
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot } from "lucide-react";
import { countOpenAiBotRequests } from "@/lib/db";

export function KanhaPendingBanner() {
  const { data } = useQuery({
    queryKey: ["ai-bot-requests-open-count"],
    queryFn: countOpenAiBotRequests,
    refetchInterval: 60_000,
    retry: false,
  });
  if (!data) return null;
  return (
    <Link
      to="/leads"
      className="mt-2 flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12.5px] font-bold text-destructive"
    >
      <Bot className="h-4 w-4 shrink-0" />
      Kanha (AI): {data} request{data === 1 ? "" : "s"} staff ka intezaar kar rahi hai. Dekho →
    </Link>
  );
}

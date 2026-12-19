// Shortcut to Register Upload, shown only to people the Owner switched ON
// (19 Dec 2026).
import { Link } from "@tanstack/react-router";
import { BookOpen } from "lucide-react";
import { useAuth } from "@/lib/auth";

export function RegisterUploadLink() {
  const { hasReceptionPermission } = useAuth();
  if (!hasReceptionPermission("registerUpload")) return null;
  return (
    <Link
      to="/register-upload"
      className="mb-3 flex items-center gap-2 rounded-xl border border-accent/50 bg-accent/15 px-3 py-2.5 text-[13px] font-bold text-primary"
    >
      <BookOpen className="h-4 w-4 shrink-0" /> Register Upload — purani files ki photo →
    </Link>
  );
}

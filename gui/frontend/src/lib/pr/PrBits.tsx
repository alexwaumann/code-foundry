import { CircleCheck, CircleDashed, CircleDot, CircleX } from "lucide-react";
import type { CheckRollupView, PrStateView } from "@/api/gh";
import { prStateText, toneText } from "@/lib/pr/tones";
import { Tip } from "@/components/ui/tooltip";
import { useNow } from "@/lib/clock";
import { formatAge } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { checksSummary, PR_CELL_AGE } from "./format";
import { prStateLook } from "./prState";

export function ChecksBadge({ checks, compact = false, branch, className }: { checks: CheckRollupView; compact?: boolean; /** Named before the label, in its tone: "⊗ main 2/16 failing". */ branch?: string; className?: string }) {
  const { tone, label } = checksSummary(checks);
  const Icon = tone === "success" ? CircleCheck : tone === "failure" ? CircleX : tone === "pending" ? CircleDot : CircleDashed;
  // Compact shows the icon alone: the label is its tooltip.
  return (
    <Tip label={compact ? label : null}>
      <span className={cn("inline-flex items-center gap-1 text-body-sm tabular-nums", toneText[tone === "none" ? "neutral" : tone], className)} role={compact ? "img" : undefined} aria-label={compact ? label : undefined} data-checks={tone}>
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {!compact && <span className="truncate">{branch ? `${branch} ${label}` : label}</span>}
      </span>
    </Tip>
  );
}

export function PrStateIcon({ state, draft }: { state: PrStateView; draft: boolean }) {
  const look = prStateLook(state, draft);
  const Icon = look.icon;
  return <Icon className={cn("size-3.5 shrink-0", prStateText[look.tone])} aria-label={look.label} />;
}

/** Relative age that refreshes every 30s. */
export function Age({ ms, className }: { ms: number | null; className?: string }) {
  const now = useNow(30_000);
  return (
    <Tip label={ms === null ? null : new Date(ms).toLocaleString()}>
      <span className={cn("text-caption tabular-nums", className)}>{ms === null ? "—" : formatAge(ms, now, PR_CELL_AGE)}</span>
    </Tip>
  );
}

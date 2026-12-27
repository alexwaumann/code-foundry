import { Box, CalendarClock, CircleCheck, CircleHelp, CircleMinus, ClockAlert, Folder, Layers, LoaderCircle, Map, Orbit } from "lucide-react";
import type { EmberFollowUpView } from "@/ember/api/emberFollowUps";
import { cn } from "@/lib/utils";

const markers = [
  [Box, "text-cf-warning-text"], [Folder, "text-cf-link"], [Layers, "text-cf-success-text"],
  [Map, "text-cf-info-text"], [Orbit, "text-cf-highlight-text"],
] as const;

/** Follow-ups carry a display name only. Give it a stable marker in the
 * journal, both orderings and the detail, even as earlier items drop out. */
export function FollowUpProject({ project, prominent }: { project: string; prominent?: boolean }) {
  let hash = 0;
  for (const ch of project.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const [Icon, color] = markers[hash % markers.length] ?? markers[0];
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 text-caption-sm wrap-anywhere", prominent && "font-semibold text-cf-text/85")}>
      {project && <Icon aria-hidden className={cn("shrink-0 stroke-[1.8]", prominent ? "size-3.5" : "size-3", color)} />}
      {project || "No project"}
    </span>
  );
}

const status = {
  scheduled: { Icon: CalendarClock, text: "Scheduled", color: "text-cf-info-text" },
  running: { Icon: LoaderCircle, text: "In progress", color: "text-cf-info-text" },
  needs: { Icon: CircleHelp, text: "Needs you", color: "text-cf-warning-text" },
  missed: { Icon: ClockAlert, text: "Missed", color: "text-cf-warning-text" },
  delivered: { Icon: CircleCheck, text: "Delivered", color: "text-cf-success-text" },
  canceled: { Icon: CircleMinus, text: "Canceled", color: "text-cf-text-muted" },
};

export function FollowUpStatus({ state }: { state: EmberFollowUpView["state"] }) {
  const { Icon, text, color } = status[state];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-caption-sm font-medium", color)}>
      <Icon aria-hidden className={cn("size-3.5", state === "running" && "motion-safe:animate-spin")} />{text}
    </span>
  );
}

import { CircleDot, GitMerge, GitPullRequest, GitPullRequestClosed, Plug } from "lucide-react";
import type { ThreadSnoozeEventView } from "@/api/snoozeEvents";

/** The pull request events with a glyph of their own (lib/snoozeEvents.ts PR_EVENTS); the rest take the pull request's. */
const PR_EVENT_ICONS: Readonly<Record<string, typeof GitPullRequest>> = {
  "checks-done": CircleDot,
  merged: GitMerge,
  closed: GitPullRequestClosed,
};

/**
 * What a snooze until an event waits on, as a glyph: a pull request or a plugin's plug. Given the
 * pull request event (`condition`), the glyph says which where it can, as a list of them does.
 */
export function SnoozeEventIcon({ kind, condition = "", className }: { kind: ThreadSnoozeEventView["kind"]; condition?: string; className?: string }) {
  const Icon = kind === "plugin" ? Plug : (PR_EVENT_ICONS[condition] ?? GitPullRequest);
  return <Icon className={className} aria-hidden data-testid="snooze-event-icon" data-kind={kind} />;
}

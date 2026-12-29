import type { PrStateTone } from "@/lib/pr/prState";
import type { Tone } from "./model";

/**
 * The PR surfaces' tone → class tables (the PR panel, the Pull Requests page, the
 * sidebar's PR tags and plugin nodes read these). Colours are the theme's status tokens
 * (index.css), so one class follows both schemes and any imported theme.
 */

/** Text colour per tone, readable on the pane in both schemes. */
export const toneText: Record<Tone | "skipped", string> = {
  success: "text-cf-success-text",
  failure: "text-cf-error-text",
  pending: "text-cf-warning-text",
  merged: "text-cf-highlight-text",
  draft: "text-cf-text-muted",
  neutral: "text-cf-text-muted",
  skipped: "text-cf-text-muted",
};

/** A pull request's state colour (prState.ts: open, merged, closed; draft and unknown muted). */
export const prStateText: Record<PrStateTone, string> = {
  emerald: toneText.success,
  violet: toneText.merged,
  red: toneText.failure,
  muted: toneText.neutral,
};

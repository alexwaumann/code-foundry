import type { Tone } from "@/api/plugin";

/** A pill's tint per tone (MCP's PILL). */
export const tonePill: Record<Tone, string> = {
  "": "bg-cf-surface-sunken text-cf-text-muted",
  muted: "bg-cf-surface-sunken text-cf-text-muted",
  attention: "bg-cf-warning-surface text-cf-warning-text",
  error: "bg-cf-error-surface text-cf-error-text",
  ok: "bg-cf-success-surface text-cf-success-text",
};

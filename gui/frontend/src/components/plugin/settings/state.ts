import type { PluginStateView, PluginView, Tone } from "@/api/plugin";

/** A plugin's state as its pill says it, with the pill's tone. */
export function statePill(p: Pick<PluginView, "state" | "enabled" | "needsConsent" | "disabledReason">): { label: string; tone: Tone } {
  const words: Record<PluginStateView, { label: string; tone: Tone }> = {
    running: { label: "Running", tone: "ok" },
    starting: { label: "Starting", tone: "" },
    crashed: { label: "Crashed", tone: "attention" },
    failed: { label: "Failed", tone: "error" },
    stopping: { label: "Stopping", tone: "" },
    stopped: { label: "Stopped", tone: "muted" },
    disabled: { label: "Disabled", tone: "muted" },
    unknown: { label: "Unknown", tone: "muted" },
  };
  if (p.state === "disabled" && p.needsConsent && p.disabledReason) return { label: "Needs consent", tone: "attention" };
  return words[p.state];
}

/** "pid 4211 · 2 restarts": what is running, in one line ("" for a plugin that is not). */
export function processLine(p: Pick<PluginView, "pid" | "restarts" | "state">): string {
  const parts: string[] = [];
  if (p.pid > 0 && (p.state === "running" || p.state === "starting")) parts.push(`pid ${String(p.pid)}`);
  if (p.restarts > 0) parts.push(`${String(p.restarts)} ${p.restarts === 1 ? "restart" : "restarts"}`);
  return parts.join(" · ");
}

/** Who gets a contribution (`names`: its projects' names): "every project", "every project and threads without one", or the names. */
export function scopeWords(names: readonly string[], noProject: boolean): string {
  const base = names.length === 0 ? "every project" : names.join(", ");
  return noProject ? `${base} and threads without a project` : base;
}

/** Both the host editor and a permissioned executable can create Keychain entries. */
export function keepsSecrets(p: Pick<PluginView, "permissions" | "granted" | "pageCredentials">): boolean {
  return !!p.pageCredentials || p.permissions.secrets || !!p.granted?.secrets;
}

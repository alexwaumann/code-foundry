import type { PluginStateView, PluginView, Tone } from "@/api/plugin";

/** A plugin's state as its pill says it, with the pill's tone. */
export function statePill(p: Pick<PluginView, "state" | "enabled" | "needsUpdate">): { label: string; tone: Tone } {
  const words: Record<PluginStateView, { label: string; tone: Tone }> = {
    running: { label: "Running", tone: "ok" },
    starting: { label: "Starting", tone: "" },
    crashed: { label: "Crashed", tone: "attention" },
    failed: { label: "Failed", tone: "error" },
    // Made for another Code Foundry: nothing failed, something has to be updated.
    incompatible: { label: p.needsUpdate === "app" ? "Needs a newer Code Foundry" : "Needs an update", tone: "attention" },
    stopping: { label: "Stopping", tone: "" },
    stopped: { label: "Stopped", tone: "muted" },
    disabled: { label: "Disabled", tone: "muted" },
    unknown: { label: "Unknown", tone: "muted" },
  };
  return words[p.state];
}

/** "pid 4211 · 2 restarts": what is running, in one line ("" for a plugin that is not). */
export function processLine(p: Pick<PluginView, "pid" | "restarts" | "state">): string {
  const parts: string[] = [];
  if (p.pid > 0 && (p.state === "running" || p.state === "starting")) parts.push(`pid ${String(p.pid)}`);
  if (p.restarts > 0) parts.push(`${String(p.restarts)} ${p.restarts === 1 ? "restart" : "restarts"}`);
  return parts.join(" · ");
}

/** Who gets a contribution, after "New threads in": every thread without a scope, else those of its projects (`names`) and, with noProject, those without one. */
export function scopeWords(scope: { names: readonly string[]; noProject: boolean } | null): string {
  if (!scope) return "every project and threads without a project";
  if (scope.names.length === 0) return "no project";
  const base = scope.names.join(", ");
  return scope.noProject ? `${base} and threads without a project` : base;
}

/** The meta line's count of a plugin's skills: "1 skill for agents", "2 skills for agents"; "" for none. */
export function skillsWords(n: number): string {
  if (n === 0) return "";
  return `${String(n)} ${n === 1 ? "skill" : "skills"} for agents`;
}

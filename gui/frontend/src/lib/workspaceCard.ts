/** The rule for a workspace's name, as the daemon takes it. Pure. */
import { WORKSPACE_PRIMARY } from "./projectSet";

/** A workspace name as the daemon takes it: trimmed, at most 100 bytes, not "workspace" (the primary keyword); "" when fine. */
export function workspaceNameError(name: string, others: readonly string[] = []): string {
  const n = name.trim();
  if (!n) return "Name it.";
  if (new TextEncoder().encode(n).length > 100) return "That name is too long.";
  if (n.toLowerCase() === WORKSPACE_PRIMARY) return "“workspace” is reserved.";
  if (others.some((o) => o.toLowerCase() === n.toLowerCase())) return `A workspace named “${n}” exists.`;
  return "";
}

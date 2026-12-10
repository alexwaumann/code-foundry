/**
 * Thread.busy_tool's line (internal/store/thread/busytool.go): "<tool> <argument>" for the
 * tool Claude is running now, the argument the live tool strip shows as a step's target. The
 * mock's projector side is MockThreadLogs.busyLine: the latest started top-level call whose
 * result has not arrived, a background launch not counting once it launched.
 */
import { trimSpace } from "./goStrings";

/** maxBusyTool: the line's cap in runes. */
const MAX_BUSY_TOOL = 160;

/** toolLine: an MCP tool reads "<server> <tool>"; input that does not parse leaves the name alone. */
export function toolLine(name: string, input: string, cwd: string): string {
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(input);
  } catch {
    // partial or junk input: no argument
  }
  const obj = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  const s = (k: string): string => (typeof obj[k] === "string" ? obj[k] : "");
  let arg = "";
  switch (name) {
    case "Bash":
      arg = firstLineOf(s("command"));
      break;
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      arg = relTo(cwd, s("file_path") || s("notebook_path"));
      break;
    case "Grep":
    case "Glob":
      arg = s("pattern");
      break;
    case "LS":
      arg = relTo(cwd, s("path"));
      break;
    case "Agent":
    case "Task":
      arg = s("description");
      break;
    case "WebFetch":
      arg = s("url").replace(/^https:\/\//, "").replace(/^http:\/\//, "");
      break;
    case "WebSearch":
      arg = s("query");
      break;
    case "TodoWrite":
      break;
    default: {
      const mcp = mcpTool(name);
      if (mcp) [name, arg] = mcp;
      else arg = firstLineOf(firstString(input));
    }
  }
  return capRunes(trimSpace(`${name} ${trimSpace(arg)}`), MAX_BUSY_TOOL);
}

/** mcpTool: "mcp__<server>__<tool>" split; undefined for any other name. */
function mcpTool(name: string): [string, string] | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  const rest = name.slice("mcp__".length);
  const i = rest.indexOf("__");
  if (i < 0) return undefined;
  const [server, tool] = [rest.slice(0, i), rest.slice(i + 2)];
  return server !== "" && tool !== "" ? [server, tool] : undefined;
}

/** firstString: the first non-blank top-level string value of a JSON object, in document order. */
function firstString(input: string): string {
  let v: unknown;
  try {
    v = JSON.parse(input);
  } catch {
    return "";
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "";
  for (const x of Object.values(v)) if (typeof x === "string" && trimSpace(x) !== "") return x;
  return "";
}

/** firstLineOf: the first line, with " …" when more follows. */
function firstLineOf(s: string): string {
  const t = trimSpace(s);
  const nl = t.indexOf("\n");
  if (nl < 0) return trimSpace(t);
  const line = trimSpace(t.slice(0, nl));
  return trimSpace(t.slice(nl + 1)) !== "" ? `${line} …` : line;
}

/** relTo: path relative to cwd when inside it. */
function relTo(cwd: string, path: string): string {
  const root = cwd.replace(/\/+$/, "");
  return root !== "" && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

/** capRunes: cut to n runes, ending in "…" when cut. */
function capRunes(s: string, n: number): string {
  const r = Array.from(s);
  return r.length <= n ? s : `${trimSpace(r.slice(0, n - 1).join(""))}…`;
}

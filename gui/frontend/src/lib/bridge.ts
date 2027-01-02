/**
 * The page↔host message contract of the bridge: what a page shown in a thread posts to
 * its parent through `/cf/v1/bridge.js`, and what the host (stores/bridgeHost.ts) posts
 * back. Parsing, arg filling and the reply shapes; pure.
 *
 * Every frame's src carries a nonce in its query (`?cf-nonce=<nonce>`, withNonce), and the
 * script sends it back on every message: the host hears only its own frame's window, at
 * its origin, with its nonce. A frame navigated to any other URL (another page's grant included) loses
 * it, so it gets no bridge. The query, not the fragment: the fragment is the page's own (`#/route`,
 * `:target`).
 *
 * Page → host (every message carries `cf: 1` and `nonce`):
 * - `{ type: "cf:run", id, verb, args, yes }`, args an object of strings; yes: true is the
 *   page's answer to the question the command asks first, left out otherwise
 * - `{ type: "cf:invoke", id, name, args, yes }`: an action or a navigation of pluginsdk/pageapi,
 *   args an object of JSON
 * - `{ type: "cf:hello", contract }`: the script started; the only message `cf:ready` answers.
 *   `contract` is what the page is written for, left out by a page from before there was one
 *   (lib/outdatedPage.ts)
 * - `{ type: "cf:gone", member }`: such a page looked for a part of `window.cf` that is gone
 * - `{ type: "cf:refused", call, code, message }`: the script refused a call itself
 * - `{ type: "cf:bye" }`: the document goes (pagehide); its calls and watches stop
 * - `{ type: "cf:store", id, key, value }`, value a JSON text or null to remove
 * - `{ type: "cf:cancel", id }`: the page gave up on a run, an action or a fetch (its timeout)
 * - `{ type: "cf:fetch", id, url, method, headers, body, timeout }`: an HTTP request the
 *   daemon makes (PageService.Fetch), headers an object of strings, body a string,
 *   timeout ms; counted with the runs
 * - `{ type: "cf:read", id, name, args, select }` and `{ type: "cf:watch", id, name, args, select }`:
 *   a resource of pluginsdk/pageapi, args an object of JSON, select a list of paths or left
 *   out; `cf:cancel` ends a read, `{ type: "cf:unwatch", id }` a watch
 * (`cf:resize` and `cf:theme:ack` predate the bridge: components/page/previewGrant.ts.)
 *
 * Host → page:
 * - `{ type: "cf:ready", cf: 1, thread: { id, name } | null, theme, verbs, actions, storage, refusal }`
 * - `{ type: "cf:result", id, result }`, result a PageResult (pagelib/result.ts): `data` is the JSON
 *   of a run or an action, `message` its text; a fetch's `data` is
 *   `{ status, statusText, headers, body, url }`, whatever the status
 * - `{ type: "cf:resource", values: [{ id, result, ended?, cleared? }] }`: a read's answer, or what
 *   watches have now, a PageResult too (`cleared`: ResourceValue). All that one change concerns is in one message, so that the page
 *   can draw it at once. `ended`: nothing more comes for that watch
 * - `{ type: "cf:pending", id, reason: "confirm" }`: the run waits on the user (its confirm
 *   dialog is open or queued), so the page stops its clock; `{ type: "cf:resume", id }`
 *   once answered yes
 * - `{ type: "cf:storage", values }`: the page file's whole storage, after another frame
 *   of the thread wrote or a write was refused
 */
import { artifactActions } from "@/api/artifactActions";
import type { ArgSpecView } from "@/api/command";
import { failed } from "@/api/pageFailure";
import { pageOperations } from "@/api/pageOperations";
import type { PublishedTheme } from "@/api/ui";
import type { PageFailure, PageResult } from "@/pagelib/result";

/** A call's id as the page chose it, echoed back as is. */
export type CallId = string | number;

/** A page message the host acts on; `bad` is one with an id whose rest does not parse (answered `invalid`). */
export type PageMessage =
  | { kind: "run"; id: CallId; verb: string; args: Record<string, string>; yes?: true }
  | { kind: "invoke"; id: CallId; name: string; args: object; yes?: true; ask?: true; pick?: true }
  | { kind: "gone" }
  | { kind: "refused" }
  | { kind: "hello"; contract?: number }
  | { kind: "bye" }
  | { kind: "store"; id: CallId; key: string; value: string | null }
  | { kind: "cancel"; id: CallId }
  | { kind: "read" | "watch"; id: CallId; name: string; args: object; select?: unknown }
  | { kind: "unwatch"; id: CallId }
  | { kind: "fetch"; id: CallId; url: string; method: string; headers: Record<string, string>; body: string; timeout: number }
  | { kind: "bad"; id: CallId; call: string; message: string };

function callId(v: unknown): CallId | null {
  if (typeof v === "string" && v !== "") return v;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return null;
}

/**
 * What one page may hold at the host at once, and the largest message it hears. The
 * page script queues runs past `runs` itself.
 */
export const BRIDGE_LIMITS = {
  runs: 32,
  messageChars: 256 * 1024,
  /** The JSON of a read's or a watch's arguments (bridge.js says so first, in bytes). */
  resourceArgsChars: 8 * 1024,
  /** The JSON of an action's, but one that carries a file's contents, which has its sentLimit. */
  invokeArgsChars: 392 * 1024,
  /** A cf:fetch's url, method, headers and body: a 1 MiB body and some. */
  fetchChars: 1024 * 1024 + 64 * 1024,
  /** cf.fetch's timeout when the page gives none, and the longest it may ask for. */
  fetchTimeoutMs: 30_000,
  fetchMaxTimeoutMs: 120_000,
} as const;

/** The query parameter of a frame's nonce (internal/bridge/bridge.js reads it). */
export const NONCE_PARAM = "cf-nonce";

/** A fresh nonce for one frame: 128 random bits, URL-safe. */
export function frameNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The frame's src: `url` with `cf-nonce=<nonce>` in its query (after the URL's own
 * parameters; its fragment, the page's own, untouched). A URL that does not parse gets it
 * appended before any fragment.
 */
export function withNonce(url: string, nonce: string): string {
  try {
    const u = new URL(url);
    u.searchParams.set(NONCE_PARAM, nonce);
    return u.toString();
  } catch {
    const hash = url.indexOf("#");
    const head = hash < 0 ? url : url.slice(0, hash);
    const tail = hash < 0 ? "" : url.slice(hash);
    return `${head}${head.includes("?") ? "&" : "?"}${NONCE_PARAM}=${nonce}${tail}`;
  }
}

/**
 * Whether a message from the frame's window may be heard by its host: it carries the
 * frame's nonce or, when `optional` (a page's own `cf:resize` and `cf:theme:ack`, which a
 * page without the script posts with no nonce), none at all. A wrong nonce never passes.
 */
export function nonceMatches(data: unknown, nonce: string, optional = false): boolean {
  if (typeof data !== "object" || data === null) return false;
  const got = (data as { nonce?: unknown }).nonce;
  if (got === undefined) return optional;
  return got === nonce;
}

/** The characters of a message's own fields the host would pass on, stopping once past the cap. */
function messageChars(m: Record<string, unknown>): number {
  let n = 0;
  for (const k of ["type", "verb", "key", "value"]) if (typeof m[k] === "string") n += m[k].length;
  if (typeof m.id === "string") n += m.id.length;
  const args = m.args;
  if (typeof args === "object" && args !== null && !Array.isArray(args)) {
    for (const [k, v] of Object.entries(args)) {
      n += k.length + (typeof v === "string" ? v.length : 0);
      if (n > BRIDGE_LIMITS.messageChars) break;
    }
  }
  return n;
}

/** The messages with an id, which names the call they make or end. */
const CALLS: ReadonlySet<string> = new Set(["cf:run", "cf:invoke", "cf:store", "cf:cancel", "cf:fetch", "cf:read", "cf:watch", "cf:unwatch"]);

/**
 * A bridge message from a page, or null for anything else (cf:resize, cf:theme:ack, stray
 * messages, and any message whose fields pass BRIDGE_LIMITS.messageChars: ignored, not
 * answered). The caller checked the nonce.
 */
export function parsePageMessage(data: unknown): PageMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.cf !== 1 || typeof m.type !== "string") return null;
  if (m.type === "cf:hello") return { kind: "hello", ...(typeof m.contract === "number" && { contract: m.contract }) };
  if (m.type === "cf:bye") return { kind: "bye" };
  if (m.type === "cf:gone") return { kind: "gone" };
  if (m.type === "cf:refused") return { kind: "refused" };
  if (!CALLS.has(m.type)) return null;
  const id = callId(m.id);
  if (id === null) return null;
  // It may be larger than the others, and says so itself when it is too large.
  if (m.type === "cf:invoke") return parseInvoke(id, m);
  if (messageChars(m) > BRIDGE_LIMITS.messageChars) return null;
  if (m.type === "cf:read" || m.type === "cf:watch") return parseResource(id, m.type === "cf:read" ? "read" : "watch", m);
  if (m.type === "cf:unwatch") return { kind: "unwatch", id };
  if (m.type === "cf:fetch") return parseFetch(id, m);
  if (m.type === "cf:cancel") return { kind: "cancel", id };
  if (m.type === "cf:store") {
    if (typeof m.key !== "string" || m.key === "") return { kind: "bad", id, call: "cf.storage", message: "cf:store needs a key" };
    if (m.value !== null && typeof m.value !== "string") return { kind: "bad", id, call: "cf.storage", message: "cf:store value must be JSON text or null" };
    return { kind: "store", id, key: m.key, value: m.value };
  }
  if (typeof m.verb !== "string" || m.verb.trim() === "") return { kind: "bad", id, call: "cf.run", message: "cf:run needs a verb" };
  const verb = m.verb.trim();
  const raw: unknown = m.args ?? {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { kind: "bad", id, call: verb, message: "cf:run args must be an object of strings" };
  const args: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") return { kind: "bad", id, call: verb, message: `cf:run arg ${k} must be a string` };
    args[k] = v;
  }
  return { kind: "run", id, verb, args, ...(m.yes === true && { yes: true }) };
}

/** A cf:invoke. Whether the app has that action, and what it takes, are checked later. */
function parseInvoke(id: CallId, m: Record<string, unknown>): PageMessage {
  const bad = (message: string): PageMessage => ({ kind: "bad", id, call: "cf.invoke", message });
  if (typeof m.name !== "string" || m.name === "") return bad("cf:invoke needs a name");
  const args = m.args ?? {};
  if (typeof args !== "object" || Array.isArray(args)) return bad("cf:invoke args must be an object");
  if (JSON.stringify(args).length > (pageOperations.get(m.name)?.sentLimit ?? BRIDGE_LIMITS.invokeArgsChars)) return bad("cf:invoke args are too large");
  return { kind: "invoke", id, name: m.name, args, ...(m.yes === true && { yes: true }), ...(m.ask === true && { ask: true }), ...(m.pick === true && { pick: true }) };
}

/** A cf:fetch, or null past BRIDGE_LIMITS.fetchChars (ignored, as any message too large). */
function parseFetch(id: CallId, m: Record<string, unknown>): PageMessage | null {
  const bad = (message: string): PageMessage => ({ kind: "bad", id, call: "cf.fetch", message });
  if (typeof m.url !== "string" || m.url === "") return bad("cf:fetch needs a url");
  const method = m.method === undefined ? "GET" : m.method;
  if (typeof method !== "string") return bad("cf:fetch method must be a string");
  const body = m.body ?? "";
  if (typeof body !== "string") return bad("cf:fetch body must be a string");
  const raw: unknown = m.headers ?? {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("cf:fetch headers must be an object of strings");
  const headers: Record<string, string> = {};
  let n = m.url.length + method.length + body.length;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") return bad(`cf:fetch header ${k} must be a string`);
    headers[k] = v;
    n += k.length + v.length;
  }
  if (n > BRIDGE_LIMITS.fetchChars) return null;
  const t = m.timeout;
  const timeout = typeof t === "number" && Number.isFinite(t) && t > 0 ? Math.min(Math.round(t), BRIDGE_LIMITS.fetchMaxTimeoutMs) : BRIDGE_LIMITS.fetchTimeoutMs;
  return { kind: "fetch", id, url: m.url, method, headers, body, timeout };
}

/** A cf:read or a cf:watch. What the resource takes, and the paths of select, are the daemon's to check. */
function parseResource(id: CallId, kind: "read" | "watch", m: Record<string, unknown>): PageMessage {
  const bad = (message: string): PageMessage => ({ kind: "bad", id, call: `cf.${kind}`, message });
  if (typeof m.name !== "string" || m.name === "") return bad(`cf:${kind} needs a name`);
  const args = m.args ?? {};
  if (typeof args !== "object" || Array.isArray(args)) return bad(`cf:${kind} args must be an object`);
  if (JSON.stringify(args).length > BRIDGE_LIMITS.resourceArgsChars) return bad(`cf:${kind} args are too large`);
  return { kind, id, name: m.name, args, ...(m.select !== undefined && { select: m.select }) };
}

/** The host of a fetch's URL, for what the error strip names ("cf.fetch api.example.com"); never its path or query. */
export function fetchCall(url: string): string {
  try {
    return `cf.fetch ${new URL(url).host}`;
  } catch {
    return "cf.fetch";
  }
}

/** Where a page's calls run: its thread, and the checkout that thread works in (its cwd). */
export interface PagePlace {
  /** "" for a page no thread owns. */
  threadId: string;
  /** The thread's worktree path ($HOME for a thread without a project); "" when unknown. */
  cwd: string;
}

/** The arg a verb that starts a thread moves every window with (`--focus`, default true). */
const FOCUS_ARG = "focus";

/**
 * The args the CLI inside the thread would send, for every arg the page did not pass:
 * - one that defaults to `$CODE_FOUNDRY_THREAD` (ArgSpec.default_to_thread_env) gets the
 *   thread's id, unless the page passed an arg that narrows the call by itself (thread_env_unless:
 *   worktree.list with a project lists that project's checkouts);
 * - one that defaults to the CLI's working directory (default_to_cwd) gets the thread's
 *   checkout, where its CLI runs;
 * - and one deviation: a verb whose `focus` defaults to true (one that starts a thread and
 *   moves every window to it) gets "false", so a page never takes the user's view, nor
 *   unmounts itself mid-handler, unless it passes `focus: true`.
 * An explicit "" stays, as `--flag=` opts out on the CLI.
 */
export function fillPageArgs(args: Readonly<Record<string, string>>, specs: readonly ArgSpecView[], place: PagePlace): Record<string, string> {
  const out = { ...args };
  for (const a of specs) {
    if (a.name in out) continue;
    if (a.defaultToThreadEnv) {
      // A page no thread owns sends none, as the CLI outside a thread does.
      if (place.threadId && !a.threadEnvUnless?.some((n) => n in args)) out[a.name] = place.threadId;
    } else if (a.defaultToCwd && place.cwd) out[a.name] = place.cwd;
    else if (a.name === FOCUS_ARG && a.type === "bool" && a.defaultValue === "true") out[a.name] = "false";
  }
  return out;
}

/** A command's structured result (InvokeCommandResponse.result_json) parsed; null when it has none or it is not JSON. */
export function resultJson(s: string): unknown {
  if (!s) return null;
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

export interface ReadyMessage {
  type: "cf:ready";
  cf: 1;
  /** The thread the page acts for; null for a page no thread owns (allowed or not). */
  thread: { id: string; name: string } | null;
  theme: PublishedTheme;
  /** Every plugin command's name, so the page asks for a click only for one there is: a name that is no command goes to the host, which says so. */
  verbs: string[];
  /** The same for cf.invoke. */
  actions: string[];
  /** The page's storage: key → the value's JSON text (its file's). */
  storage: Record<string, string>;
  /** Why the page may use nothing ("" when it may): every call it makes is refused with it. */
  refusal: string;
}

/**
 * Whom a frame's bridge acts for: a thread (its own page), the page alone (trusted, and no
 * thread owns it: app-wide verbs and resources), or nobody, every call refused with `refusal`.
 */
export type ReadyAccess = { kind: "thread"; thread: { id: string; name: string } } | { kind: "page" } | { kind: "none"; refusal: string };

export function readyMessage(
  access: ReadyAccess,
  theme: PublishedTheme,
  storage: Readonly<Record<string, string>> = {},
  verbs: readonly string[] = [],
): ReadyMessage {
  const some = access.kind !== "none";
  return {
    type: "cf:ready",
    cf: 1,
    thread: access.kind === "thread" ? access.thread : null,
    theme,
    verbs: some ? [...verbs].sort() : [],
    actions: some ? [...artifactActions] : [],
    storage: some ? { ...storage } : {},
    refusal: access.kind === "none" ? access.refusal : "",
  };
}

/** A run waits on the user: its confirm dialog is open, or queued behind another. */
export interface PendingMessage {
  type: "cf:pending";
  id: CallId;
  reason: "confirm";
}

/** The user answered a run's confirmation yes: its clock runs again. */
export interface ResumeMessage {
  type: "cf:resume";
  id: CallId;
}

/** The page file's whole storage, for a frame whose copy may be behind. */
export interface StorageMessage {
  type: "cf:storage";
  values: Record<string, string>;
}

/** A fetch's answer as the page gets it: the daemon's, whatever the status. */
export interface FetchResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  url: string;
}

export interface ResultMessage {
  type: "cf:result";
  id: CallId;
  result: PageResult<unknown>;
}

/** What a command ended with: one that ends with an exit code of its own, which a terminal shows, has failed, with what it found beside that. */
export function runResult(res: { message: string; resultJson: string; exitCode?: number } | null): PageResult<unknown> {
  const data = res ? resultJson(res.resultJson) : null;
  if (res?.exitCode) return { ...failed("failed", res.message || `the command ended with code ${String(res.exitCode)}`), ...(data !== null && { data }) };
  return { ok: true, data, ...(res?.message && { message: res.message }) };
}

/** The user's no. A command that asks twice may have done something before the second question. */
export function declinedRun(res: { message: string } | null): PageFailure<never> {
  return failed("declined", res?.message ? `the user declined, after this: ${res.message}` : "the user declined");
}

export function fetchResult(res: FetchResult): PageResult<FetchResult> {
  return { ok: true, data: { status: res.status, statusText: res.statusText, headers: { ...res.headers }, body: res.body, url: res.url } };
}

/** A read's or an action's answer, or what a watch has now. `ended`: the watch is over. `cleared`: as in WatchTold (components/plugin/pageWatches.ts). */
export interface ResourceValue {
  id: CallId;
  result: PageResult<unknown>;
  ended?: true;
  cleared?: true;
}

export interface ResourceMessage {
  type: "cf:resource";
  values: ResourceValue[];
}

/** The refusal of a page the user has not trusted, or trusts no more. */
export const NOT_TRUSTED: PageFailure<never> = failed("untrusted", "this page is not trusted to use Code Foundry");

/** The refusal of a file the daemon never gives a bridge (PageAccess.unavailable_reason). */
export function pageUnavailable(reason: string): PageFailure<never> {
  return failed("untrusted", reason ? `Code Foundry gives this page no bridge: ${reason}` : "Code Foundry gives this page no bridge");
}

/** The refusal of what changes something, from a page the user is not in (BridgeFrame.userPresent). */
export function needsGesture(call: string): PageFailure<never> {
  return failed("gesture", `${call} changes something, so it runs only within 5 s of a click or key press in the page: start it in the handler, before slow awaits`);
}

/** The refusal of a name that is no command, whatever the gesture: the page's author guessed or misspelt it. */
export function unknownVerb(verb: string, said?: string): PageFailure<never> {
  const where = "code-foundry command.list lists the commands, a plugin's as plugin.<name>.<command>";
  // The daemon's words, when it said why: one from before 1.0.0 has another name now.
  return failed("invalid", said ? `${said} (${where})` : `unknown command ${JSON.stringify(verb)}: ${where}`);
}

/**
 * The refusal of an operation's name in cf.run, or null for any other. A command and an operation
 * that share a name do the same thing, and a page has one way to it. What only a plugin's page can
 * call stays a command here.
 */
export function runsAsOperation(name: string): PageFailure<never> | null {
  const op = pageOperations.get(name);
  if (!op || op.pluginPagesOnly) return null;
  const call = (method: string) => `cf.${method}(${JSON.stringify(name)}, …)`;
  const how = op.kind !== "read" ? call("invoke") : op.watch ? `${call("read")} or ${call("watch")}` : call("read");
  // A plugin's own operation (plugin.open) names the plugin, which its command takes as its first word.
  const plugin = name.startsWith("plugin.") && "plugin" in op.args ? " naming the plugin in its plugin argument," : "";
  return failed("invalid", `${name} is an operation of the app and no verb for cf.run: call ${how},${plugin} with its arguments in camelCase`);
}

/** What a page uses instead of a command of the app's that cf.run ran before 1.0.0, where there is more to say than that. */
const INSTEAD: Readonly<Record<string, string>> = {
  "page.check": "a page has no use for it; an agent checks with the CLI",
  "page.get": "the app gives a page what it needs as it opens it, and cf.thread says whom it acts for",
  "plugin.secrets.list": "a plugin's secrets are its own: a self-contained page keeps its own with cfView.credentials",
  // A page follows what it waits for rather than holding a call open for as long as a turn runs.
  "thread.wait": 'a page follows the turn with cf.watch("thread.list", {thread: [id]}) until its status is no longer busy',
};

/** The refusal of a command of the app's in cf.run, which runs a plugin's own commands only (what cf:ready names). */
export function appCommand(verb: string): PageFailure<never> {
  const instead = INSTEAD[verb];
  return failed("invalid", instead ? `${verb} is not for a page: ${instead}`
    : `${verb} is no command that cf.run runs: it runs a plugin's own commands (plugin.<name>.<command>), and the app's are operations, for cf.invoke and cf.read`);
}

/** Where each kind of name is listed, for whoever wrote the page: no command lists the actions. */
export const LISTED = {
  action: "the reference of the code-foundry-plugin skill lists the actions",
  read: "code-foundry command.list --kind read lists the reads",
} as const;

/** The same for cf.invoke. */
export function unknownAction(name: string): PageFailure<never> {
  return failed("invalid", `unknown action ${JSON.stringify(name)}: ${LISTED.action}, and cf.run runs a plugin's own commands (code-foundry command.list)`);
}

/** The refusal of `yes` among a command's args, where the CLI's `--yes` would be. */
export function yesInArgs(verb: string): PageFailure<never> {
  return failed("invalid", `${verb} has no arg yes: say it beside them, cf.run(${JSON.stringify(verb)}, args, { yes: true })`);
}

/** The refusal of a call that needs the page's thread, from a page no thread owns: not-applicable, as the same call from this page always gets it. */
export function needsThread(call: string): PageFailure<never> {
  return failed("not-applicable", `this page has no thread (no thread showed or wrote it), and ${call} needs one`);
}

/**
 * artifact.attach's static page checks, as the daemon runs them on the page it showed
 * (internal/command commands_page_static.go pageChecks and pageListChecks, with
 * commands_page_static_arbitrary.go, _classes.go, _actions.go and _scan.go): what a page the model wrote
 * misses or gets wrong, said back at once. The class set is read from the /cf/v1/ui.css the
 * daemon serves (internal/pagelib/dist), as pagelib.UIClass reads it.
 */
import { readFileSync } from "node:fs";
import { pageOperations } from "../src/api/pageOperations";

const THEME_CSS = "/cf/v1/theme.css";
const BRIDGE = "/cf/v1/bridge.js";
const OLD_BRIDGE = "/cf/bridge.js";
const JSX = "/cf/v1/jsx.js";
const TAILWIND = "/cf/v1/tailwind.js";
const UI_CSS = "/cf/v1/ui.css";

/** pagelib.Names: a document names a file by its address, the one with the version or the one from before it. */
const names = (text: string, path: string) => text.includes(path) || text.includes(path.replace("/cf/v1/", "/cf/"));
/** pagelib.Unversioned: the addresses without a version that a document names, the bridge's apart. */
const unversioned = (text: string) =>
  [...new Set(text.match(/\/cf\/(?:(?:jsx|tailwind|ui|icons|react|react-dom|react-dom-client|jsx-runtime)\.js|(?:ui|theme)\.css|theme\.json)\b/g) ?? [])].sort();

export const WARN_NO_THEME_CSS =
  "page does not link /cf/v1/theme.css, so it will not follow the user's theme; add " +
  `<link rel="stylesheet" href="/cf/v1/theme.css"> and use --cf-* variables (--cf-surface, --cf-text, ` +
  "--cf-text-muted, --cf-accent, --cf-border, …), not fixed colors or prefers-color-scheme";
export const WARN_NO_RESIZE =
  `page does not load ${BRIDGE}; for app integration add ` +
  `<script src="${BRIDGE}"></script>` +
  "; the code-foundry-pages skill says how pages are made";
export const WARN_NO_BRIDGE = `page uses cf.* but does not load ${BRIDGE}, so window.cf is undefined; add <script src="${BRIDGE}"></script> before your own scripts`;
const EARLIER =
  "it counts as written for an earlier Code Foundry, so the app asks the user to have it updated, and runs none of its actions until then. " +
  "Check every call first: cf.run, cf.read, cf.watch, cf.invoke and cf.fetch give {ok: true, data, message} or {ok: false, code, error} and " +
  "never reject, and a fetch's HTTP status is data.status (the code-foundry-pages skill's reference/earlier-pages.md has the old and the new of each)";
const EARLIER_BRIDGE = `${EARLIER}, then load ${BRIDGE}`;
const EARLIER_ARTIFACT = `${EARLIER}, then start it with <!-- cf:artifact v1 -->`;
const WARN_REMOVED_CALLS = "page uses what Code Foundry no longer has: %s";
const UNSUPPORTED_BRIDGE = `this Code Foundry has no such script, so window.cf is undefined; load ${BRIDGE}, the contract it has (a newer Code Foundry may have the other)`;
const WARN_UNSUPPORTED_BRIDGE = `page loads %s: ${UNSUPPORTED_BRIDGE}`;
const WARN_POLLING =
  "page polls the app with cf.run on a timer (setInterval or setTimeout): use cf.watch(name, args, fn) for live data; a timer that only redraws " +
  "(a clock, relative times) or refreshes a cf.fetch is fine";
const WARN_CONFIRM = "page calls confirm(): the app asks the user in its own dialog before a verb that needs it " + "(merging a PR, archiving a busy thread); remove it";
const WARN_RESERVED_ARG = "page passes yes or force to cf.run: leave them out; the app's dialog asks the user when a " + "verb needs it (yes is refused)";
const WARN_NO_JSX_LOADER =
  "page has text/tsx, text/jsx or text/babel scripts, or imports react, @cf/ui or @cf/icons, " +
  "but does not load /cf/v1/jsx.js, so none of it runs; add " +
  `<script src="/cf/v1/jsx.js"></script>` +
  " in <head>, " +
  'before any module script, and put the code in <script type="text/tsx">';
const WARN_NO_UI_CSS = "page imports @cf/ui but does not link /cf/v1/ui.css, so the components are unstyled; add " + `<link rel="stylesheet" href="/cf/v1/ui.css">` + " after /cf/v1/theme.css";
const WARN_CDN = "page loads React, Babel or Tailwind from the internet: use the app's own, /cf/v1/jsx.js (React, @cf/ui, " + "@cf/icons, TSX) and /cf/v1/tailwind.js, which work offline and match the app";
const WARN_ARBITRARY_CLASS =
  "page uses Tailwind arbitrary values (classes like min-h-[420px]) without /cf/v1/tailwind.js, and " +
  "/cf/v1/ui.css has none, so they do nothing; use the scale (sizes go in 4px steps: min-h-112 is 448px, max-h-96 is 384px), " +
  `a style attribute, or add <script src="/cf/v1/tailwind.js"></script>`;
const WARN_UNKNOWN_CLASS =
  "page uses classes /cf/v1/ui.css does not have, so they do nothing: %s. /cf/v1/ui.css is a fixed set, " +
  "not all of Tailwind: layout, spacing, sizes on the 4px scale, the type roles, rounded-*, the cf colors " +
  "(bg-, text-, border- and hover:bg-cf-surface-raised, text-cf-text-muted, bg-cf-error-surface…); use one of those, " +
  `a style attribute or a rule in the page's own <style>, or add <script src="/cf/v1/tailwind.js"></script> for any utility`;
const WARN_SELF_CONTAINED_CALLS =
  "page starts with <!-- cf:artifact v1 --> and uses cf.run, cf.on, cf.ready, cf.storage or cf.thread, which a " +
  `self-contained page does not have: its cf has read, watch, invoke and fetch. Use those, or leave out that first line and load ${BRIDGE}`;
const WARN_SELF_CONTAINED_TSX =
  "page starts with <!-- cf:artifact v1 --> and has text/tsx, text/jsx or text/babel scripts, which do not run in a " +
  'self-contained page: write the code as JavaScript in <script type="module">, with createElement';
const WARN_SELF_CONTAINED_UI_CSS =
  "page imports @cf/ui but does not link its stylesheet, so the components are unstyled; add " + `<link rel="stylesheet" href="cf-sdk://v1/ui.css">`;
/** refusedArtifact: why a new self-contained page is not shown, and what to write instead. */
const REFUSED_ARTIFACT =
  "Code Foundry takes no new self-contained pages (those that exist still work). Leave out that first line and write an ordinary page: " +
  `<script src="${BRIDGE}"></script> in <head> gives window.cf with the same read, watch, invoke and fetch; link ${THEME_CSS} and then ${UI_CSS}` +
  ` for the app's look, in place of cf-sdk://v1/ui.css; ${JSX} runs React and @cf/ui in <script type="text/tsx"> (the code-foundry-pages skill has the skeletons)`;
const WARN_UNVERSIONED =
  `page names addresses from before there was a version in them: %s. They keep working, as v1; in a page you write, use the ones with it, such as ${JSX}`;
const WARN_UNKNOWN_ACTION =
  "page calls actions in a way that always fails: %s. The code-foundry-pages skill's reference/verbs.md has " +
  "what goes through cf.invoke and what through cf.run, with their arguments";
/** WarnShownBefore, with the earlier card's item id for %s. */
export const WARN_SHOWN_BEFORE = "this thread attached it before (%s), and both cards open it as it is now: an edit needs no other card";
/** WarnNotLinked. */
export const WARN_NOT_LINKED = "this thread does not link it, because somebody took it off: only an edit, or the user, links it again";

const bridgeCall = /\bcf\.(run|read|watch|invoke|fetch|on|ready|storage|thread)\b/;
const scriptCall = /\bcf\.(run|on|ready|storage|thread)\b/;
/** removedCalls: what is gone, its name and what to write instead. */
const removedCalls: readonly [RegExp, string, string][] = [
  [/\bcf\.(?:on|off)\s*\(/, "cf.on", "cf.watch(name, args, fn) follows a resource"],
  [/\bcfView\.on\s*\(/, "cfView.on", "cfView.watch(name, args, fn) follows a resource"],
  [/\buseEvent\b/, "useEvent", "useResource follows a resource"],
  [/\bprefetchPullRequest\b/, "prefetchPullRequest", `prefetch("pr.get", target), and call what it returns to end it`],
  [/\bcfView\.permissions\b/, "cfView.permissions", "a trusted page may use everything, so ask for nothing; cfView.workInBackground() keeps it working behind another tab"],
  [/\bcfView\.open\s*\(/, "cfView.open", `cfView.invoke("thread.open", { thread }) opens a thread, and cfView.invoke("terminal.new", { thread }) a terminal`],
  [/\bcredentials\??\.connect\s*\(/, "credentials.connect", `credentials.configure(key, { origin }) sets up both`],
  [/\bdialogs\??\.(?:register|open)\s*\(/, "cfView.dialogs", `cfView.invoke("dialog.show", { title, text, buttons }) asks a question in the app's dialog, and a form is a Dialog of the page's own (@cf/ui)`],
  [/\buseThreads?\b/, "useThreads", `useResource("thread.list", {}, { select }), and of one thread with { thread: [id] }`],
  [/\bparsePatch\b/, "parsePatch", `Diff draws a patch, and usePullRequestDiff gives a pull request's files`],
  [/\breadPullRequest(?:Diff|File)\b/, "readPullRequestDiff", `usePullRequestDiff in React; cfView.read("diff.get", …) and cfView.read("diff.file", …) elsewhere`],
];
const confirmCall = /(?:^|[^\w.$]|window\.)confirm\s*\(/;
const reservedArg = /cf\.run\(\s*[^,)]+,\s*\{(?:[^}]*?[,\s])?(?:"(?:yes|force)"|'(?:yes|force)'|yes|force)\s*:/;
const timerCall = /\bset(Interval|Timeout)\s*\(/g;
const jsxScript = /<script[^>]*\btype\s*=\s*["']?text\/(tsx|jsx|babel)\b/i;
const libImport = /\bfrom\s*["'](react|react-dom|react-dom\/client|@cf\/ui|@cf\/icons)["']/;
const uiImport = /["'](@cf\/ui|\/cf\/(?:v1\/)?ui\.js)["']/;
const cdnLib = /src\s*=\s*["']https?:\/\/[^"']*(react|babel|tailwind)/i;
const selfContained = /^\uFEFF?[ \t\r\n]*<!-- cf:artifact( v1)? -->/;
const plainCall = /\b([A-Za-z_$][\w$]*)\s*\(/g;

/** How far pollsCfRun reads a timer's arguments, or a function's head, when its brackets do not close. */
const TIMER_REACH = 400;
/** How many unknown classes the warning names before "…". */
const UNKNOWN_CLASS_MAX = 8;

interface Page {
  text: string;
  hasBridge: boolean;
  /** It loads the bridge by the address from before there was a number in it. */
  earlier: boolean;
  /** The addresses of the script for contracts that this Code Foundry does not have. */
  unsupported: string[];
  self: boolean;
  earlierSelf: boolean;
  app: boolean;
}

/** skipJS: past a string, template or comment at s[i], or i. */
function skipJS(s: string, i: number): number {
  const c = s[i];
  if (c === '"' || c === "'" || c === "`") {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === "\\") j++;
      else if (s[j] === c) return j + 1;
      else if (s[j] === "\n" && c !== "`") return j + 1;
    }
    return s.length;
  }
  if (c === "/" && s[i + 1] === "/") {
    const j = s.indexOf("\n", i);
    return j >= 0 ? j + 1 : s.length;
  }
  if (c === "/" && s[i + 1] === "*") {
    const j = s.indexOf("*/", i + 2);
    return j >= 0 ? j + 2 : s.length;
  }
  return i;
}

/** closeOf: the index of the bracket closing s[open], or -1. */
function closeOf(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; ) {
    const j = skipJS(s, i);
    if (j !== i) {
      i = j;
      continue;
    }
    const c = s[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

const isIdent = (c: string | undefined) => c !== undefined && /[\w$]/.test(c);

function identBefore(s: string, end: number): string {
  let e = end;
  while (e > 0 && (s[e - 1] === " " || s[e - 1] === "\t")) e--;
  let start = e;
  while (start > 0 && isIdent(s[start - 1])) start--;
  return s.slice(start, e);
}

function timerCallbackName(raw: string): string {
  const args = raw.trim();
  let i = 0;
  while (i < args.length && isIdent(args[i])) i++;
  if (i === 0 || /[0-9]/.test(args[0] ?? "")) return "";
  const rest = args.slice(i).trim();
  return rest === "" || rest.startsWith(",") ? args.slice(0, i) : "";
}

function definitionOf(text: string, name: string): string {
  const q = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`\\bfunction\\s*\\*?\\s*${q}\\s*\\(|(?:^|[^\\w$.])${q}\\s*=[^=>]`).exec(text);
  if (!m) return "";
  const start = m.index;
  const end0 = m.index + m[0].length;
  if (m[0].endsWith("(")) {
    const params = closeOf(text, end0 - 1);
    if (params < 0) return "";
    const open = text.indexOf("{", params);
    if (open >= 0) {
      const end = closeOf(text, open);
      if (end >= 0) return text.slice(start, end + 1);
    }
    return text.slice(start, Math.min(text.length, params + TIMER_REACH));
  }
  for (let i = end0 - 1; i < text.length; ) {
    const j = skipJS(text, i);
    if (j !== i) {
      i = j;
      continue;
    }
    const c = text[i];
    if (c === "(" || c === "[") {
      const end = closeOf(text, i);
      if (end < 0) return text.slice(start, Math.min(text.length, i + TIMER_REACH));
      i = end + 1;
      continue;
    }
    if (c === "{") {
      const end = closeOf(text, i);
      return end >= 0 ? text.slice(start, end + 1) : text.slice(start, Math.min(text.length, i + TIMER_REACH));
    }
    if (c === ";" || c === "<") return text.slice(start, i);
    if (c === "\n") {
      const prev = text.slice(start, i).replace(/[ \t]+$/, "");
      if (!prev.endsWith("=>") && !prev.endsWith("=")) return text.slice(start, i);
    }
    i++;
  }
  return text.slice(start);
}

function callsCfRun(text: string, code: string, depth: number): boolean {
  if (code.includes("cf.run(")) return true;
  if (depth === 0) return false;
  for (const m of code.matchAll(plainCall)) {
    if (m.index > 0 && code[m.index - 1] === ".") continue;
    const def = definitionOf(text, m[1] ?? "");
    if (def !== "" && callsCfRun(text, def, depth - 1)) return true;
  }
  return false;
}

function pollsCfRun(text: string): boolean {
  if (!text.includes("cf.run(")) return false;
  for (const m of text.matchAll(timerCall)) {
    const open = m.index + m[0].length - 1;
    let end = closeOf(text, open);
    if (end < 0) end = Math.min(text.length, m.index + m[0].length + TIMER_REACH);
    let args = text.slice(open + 1, end);
    const name = timerCallbackName(args);
    if (name !== "") args = definitionOf(text, name);
    if (callsCfRun(text, args, 2)) return true;
  }
  return false;
}

const appPage = (text: string) => bridgeCall.test(text) || uiImport.test(text) || names(text, UI_CSS) || text.includes("var(--cf-");

const classAttr = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:cn\()?["'`]([^"'`]*))/g;

function firstArbitraryClass(text: string): string {
  for (const m of text.matchAll(classAttr)) {
    for (const c of fields((m[1] ?? "") + (m[2] ?? "") + (m[3] ?? ""))) {
      const i = c.indexOf("[");
      if (i >= 0 && c.indexOf("]", i) > i) return c;
    }
  }
  return "";
}

const fields = (s: string) => s.split(/\s+/).filter(Boolean);

/** pagelib.CSSClasses: the class names css's selectors name, unescaped. */
function cssClasses(css: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < css.length; i++) {
    if (css[i] !== ".") continue;
    const [name, end] = cssIdent(css, i + 1);
    if (name !== "") out.add(name);
    i = end - 1;
  }
  return out;
}

function cssIdent(s: string, from: number): [string, number] {
  let b = "";
  let i = from;
  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === "\\" && i + 1 < s.length) {
      let j = i + 1;
      while (j < s.length && j - i <= 6 && /[0-9a-fA-F]/.test(s[j] ?? "")) j++;
      if (j > i + 1) {
        b += String.fromCodePoint(parseInt(s.slice(i + 1, j), 16));
        if (s[j] === " ") j++;
        i = j;
        continue;
      }
      b += s[i + 1] ?? "";
      i += 2;
    } else if (/[-_0-9a-zA-Z]/.test(c) || c.charCodeAt(0) >= 0x80) {
      b += c;
      i++;
    } else return [b, i];
  }
  return [b, i];
}

let uiClasses: Set<string> | undefined;
function uiClass(name: string): boolean {
  uiClasses ??= cssClasses(readFileSync(new URL("../../../internal/pagelib/dist/ui.css", import.meta.url), "utf8"));
  return uiClasses.has(name);
}

const quotedClass = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const exprClass = /\bclass(?:Name)?\s*=\s*\{/g;
const hookClass = /(?:getElementsByClassName|classList\.contains)\(\s*["']([^"']+)["']/g;
const classToken = /^-?[A-Za-z_][A-Za-z0-9_:/.%@-]*!?$/;
const classCall = new Set(["cn", "clsx", "cx", "classNames", "classnames", "twMerge", "twJoin"]);

function templateText(lit: string): string[] {
  const out: string[] = [];
  let rest = lit;
  for (;;) {
    const i = rest.indexOf("${");
    if (i < 0) return [...out, rest];
    out.push(rest.slice(0, i));
    const end = closeOf(rest, i + 1);
    if (end < 0) return out;
    rest = rest.slice(end + 1);
  }
}

function templateExprs(lit: string): string[] {
  const out: string[] = [];
  let rest = lit;
  for (;;) {
    const i = rest.indexOf("${");
    if (i < 0) return out;
    const end = closeOf(rest, i + 1);
    if (end < 0) return out;
    out.push(rest.slice(i + 2, end));
    rest = rest.slice(end + 1);
  }
}

function compared(expr: string, start: number, end: number): boolean {
  const before = expr.slice(0, start).replace(/[ \t\n]+$/, "");
  const after = expr.slice(end).replace(/^[ \t\n]+/, "");
  return before.endsWith("==") || before.endsWith("!=") || after.startsWith("==") || after.startsWith("!=");
}

function classStrings(expr: string): string[] {
  const out: string[] = [];
  const stack = [true];
  const top = () => stack[stack.length - 1] ?? true;
  for (let i = 0; i < expr.length; ) {
    const c = expr[i];
    if (c === "(") {
      const name = identBefore(expr, i);
      stack.push((name === "" && top()) || classCall.has(name));
      i++;
      continue;
    }
    if (c === "[") {
      stack.push(false);
      i++;
      continue;
    }
    if (c === "{") {
      stack.push(top());
      i++;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      if (stack.length > 1) stack.pop();
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const end = skipJS(expr, i);
      const lit = expr.slice(i + 1, Math.max(i + 1, end - 1));
      if (top() && !compared(expr, i, end)) {
        if (c === "`") out.push(...templateText(lit));
        else out.push(lit);
      }
      if (c === "`") for (const e of templateExprs(lit)) out.push(...classStrings(e));
      i = end;
      continue;
    }
    const j = skipJS(expr, i);
    i = j !== i ? j : i + 1;
  }
  return out;
}

function pageClasses(text: string): string[] {
  const found: { i: number; text: string }[] = [];
  for (const m of text.matchAll(quotedClass)) found.push({ i: m.index, text: templateText(m[1] ?? m[2] ?? "").join(" ") });
  for (const m of text.matchAll(exprClass)) {
    const open = m.index + m[0].length - 1;
    const end = closeOf(text, open);
    if (end < 0) continue;
    for (const s of classStrings(text.slice(open + 1, end))) found.push({ i: m.index, text: s });
  }
  // A stable sort, as Go's SortStableFunc.
  found.sort((a, b) => a.i - b.i);
  return found.flatMap((f) => fields(f.text).filter((c) => classToken.test(c)));
}

function unknownClasses(p: Page): string[] {
  if (!names(p.text, UI_CSS) || names(p.text, TAILWIND)) return [];
  const own = cssClasses(p.text);
  for (const m of p.text.matchAll(hookClass)) for (const c of fields(m[1] ?? "")) own.add(c);
  const out: string[] = [];
  for (const c of pageClasses(p.text)) {
    if (/[[\]]/.test(c) || own.has(c) || uiClass(c) || out.includes(c)) continue;
    if (out.length === UNKNOWN_CLASS_MAX) return [...out, "…"];
    out.push(c);
  }
  return out;
}

/** How many calls the warning of unknown actions names before "…". */
const UNKNOWN_ACTION_MAX = 8;
const invokeCall = /\b(cf|cfView|view)\.(invoke|run)\(\s*(?:"([^"\n]*)"|'([^'\n]*)')\s*([,)])/g;
const viewImport = /["']@cf\/view["']/;
const literalKey = /^(?:([A-Za-z_$][\w$]*)|"([^"]*)"|'([^']*)')\s*(?::|$)/;

function unknownActions(p: Page): string[] {
  const out: string[] = [];
  for (const m of p.text.matchAll(invokeCall)) {
    const client = m[1] ?? "";
    if (client === "view" && !viewImport.test(p.text)) continue;
    const does = m[2] ?? "";
    const name = (m[3] ?? "") + (m[4] ?? "");
    const call = `${client}.${does}("${name}")`;
    const found = pageOperations.get(name);
    const op = found?.pluginPagesOnly ? undefined : found;
    if (does === "run" && (client !== "cf" || p.self || (!op && pluginCommandName(name)))) continue;
    let wrong: string;
    if (does === "run" && !op) wrong = `${call} (cf.run runs a plugin's own commands alone, plugin.<name>.<command>)`;
    else if (does === "run") wrong = `${call} (${op?.kind === "read" ? "a read: use cf.read or cf.watch" : "an action: use cf.invoke, with its arguments in camelCase"})`;
    else if (!op) wrong = call + (!p.self && pluginCommandName(name) ? " (no such action; a plugin's command goes through cf.run)" : " (no such action)");
    else if (op.kind === "read") wrong = `${call} (a read: use ${client}.read or ${client}.watch)`;
    else {
      const takes = Object.keys(op.args);
      const not = m[5] === "," ? [...new Set(literalKeys(p.text, m.index + m[0].length))].filter((k) => !takes.includes(k)) : [];
      if (not.length === 0) continue;
      wrong = call + (takes.length === 0 ? " (takes no arguments)" : ` (does not take ${not.join(", ")}; it takes ${takes.join(", ")})`);
    }
    if (out.includes(wrong)) continue;
    if (out.length === UNKNOWN_ACTION_MAX) return [...out, "…"];
    out.push(wrong);
  }
  return out;
}

/** pluginCommandName: spelt as a plugin's command, plugin.<name>.<command> (the host's own plugin.* verbs too). */
const pluginCommandName = (name: string): boolean => name.startsWith("plugin.") && name.slice("plugin.".length).includes(".");

function literalKeys(s: string, from: number): string[] {
  let i = skipSpace(s, from);
  if (s[i] !== "{") return [];
  const end = closeOf(s, i);
  const out: string[] = [];
  for (i++; i < end; i++) {
    i = skipSpace(s, i);
    const to = memberEnd(s, i, end);
    const m = literalKey.exec(s.slice(i, to));
    if (m) out.push((m[1] ?? "") + (m[2] ?? "") + (m[3] ?? ""));
    i = to;
  }
  return out;
}

function memberEnd(s: string, from: number, end: number): number {
  for (let i = from; i < end; i++) {
    const j = skipJS(s, i);
    if (j !== i) {
      i = j - 1;
      continue;
    }
    const c = s[i];
    if (c === ",") return i;
    if (c === "(" || c === "[" || c === "{") i = Math.max(i, closeOf(s, i));
  }
  return end;
}

function skipSpace(s: string, from: number): number {
  for (let i = from; ; ) {
    const j = s[i] === "/" ? skipJS(s, i) : i;
    if (j !== i) i = j;
    else if (/\s/.test(s[i] ?? "")) i++;
    else return i;
  }
}

const pageChecks: [string, (p: Page) => boolean][] = [
  [WARN_NO_THEME_CSS, (p) => p.app && !p.self && !names(p.text, THEME_CSS)],
  [WARN_NO_RESIZE, (p) => !p.hasBridge && !p.self && !p.text.includes("cf:resize") && !bridgeCall.test(p.text)],
  [WARN_NO_BRIDGE, (p) => !p.hasBridge && !p.self && bridgeCall.test(p.text)],
  [WARN_SELF_CONTAINED_CALLS, (p) => p.self && scriptCall.test(p.text)],
  [`page loads ${OLD_BRIDGE}: ${EARLIER_BRIDGE}`, (p) => p.earlier],
  [`page starts with <!-- cf:artifact -->: ${EARLIER_ARTIFACT}`, (p) => p.earlierSelf],
  [WARN_NO_JSX_LOADER, (p) => !p.self && !names(p.text, JSX) && (jsxScript.test(p.text) || (libImport.test(p.text) && !p.text.includes('type="importmap"')))],
  [WARN_NO_UI_CSS, (p) => uiImport.test(p.text) && !p.self && !names(p.text, UI_CSS)],
  [WARN_SELF_CONTAINED_TSX, (p) => p.self && jsxScript.test(p.text) && !cdnLib.test(p.text)],
  [WARN_SELF_CONTAINED_UI_CSS, (p) => p.self && uiImport.test(p.text) && !p.text.includes("cf-sdk://v1/ui.css")],
  [WARN_CDN, (p) => cdnLib.test(p.text) && !p.self],
  [WARN_POLLING, (p) => pollsCfRun(p.text)],
  [WARN_CONFIRM, (p) => confirmCall.test(p.text)],
  [WARN_RESERVED_ARG, (p) => reservedArg.test(p.text)],
  // commands_page_static_arbitrary.go's init appends it.
  [WARN_ARBITRARY_CLASS, (p) => !p.self && !names(p.text, TAILWIND) && firstArbitraryClass(p.text) !== ""],
];

/** pageOf, with bridge.Loads and page.SelfContained. */
function pageOf(text: string): Page {
  const loads = [...text.matchAll(/\/cf\/(?:v(\d+)\/)?bridge\.js/g)];
  const served = loads.filter((m) => m[1] === undefined || m[1] === "1");
  const unsupported = [...new Set(loads.filter((m) => m[1] !== undefined && m[1] !== "1").map((m) => m[0]))];
  const self = selfContained.exec(text);
  return {
    text, hasBridge: served.length > 0, earlier: served.length > 0 && !served.some((m) => m[1]), unsupported,
    self: !!self, earlierSelf: !!self && !self[1], app: appPage(text),
  };
}

/** refuseSelfContained's words: a page that starts as a self-contained one where it may not (MockPages.takesSelfContained), else "". */
export function refusedSelfContained(path: string, text: string, takes: boolean): string {
  return !takes && selfContained.test(text) ? `${path} starts with <!-- cf:artifact -->: ${REFUSED_ARTIFACT}` : "";
}

/** OtherContract: what a page's document has of another one than this app's, as problems of a page check. */
export function otherContract(text: string, takesSelfContained: boolean) {
  const p = pageOf(text);
  const refused = p.self && !takesSelfContained;
  const found = [
    ...p.unsupported.map((call) => [call, "unsupported", UNSUPPORTED_BRIDGE] as const),
    ...(p.earlier ? [[OLD_BRIDGE, "outdated", EARLIER_BRIDGE] as const] : []),
    ...(refused ? [["<!-- cf:artifact -->", "unsupported", REFUSED_ARTIFACT] as const] : []),
    ...(p.earlierSelf && !refused ? [["<!-- cf:artifact -->", "outdated", EARLIER_ARTIFACT] as const] : []),
    ...removedCalls.filter(([use]) => use.test(text)).map(([, name, instead]) => [name, "outdated", `it is gone: ${instead}`] as const),
  ];
  return found.map(([call, code, message]) => ({ kind: "bridge", call, code, message, where: "", count: 1 }));
}

/** pageWarnings over a page's text: pageChecks' warnings in order, then pageListChecks' in the order of Go's files. */
export function pageWarnings(text: string): string[] {
  const p = pageOf(text);
  const out = pageChecks.filter(([, warn]) => warn(p)).map(([w]) => w);
  if (p.unsupported.length > 0) out.push(WARN_UNSUPPORTED_BRIDGE.replace("%s", p.unsupported.join(", ")));
  const old = unversioned(text);
  if (old.length > 0) out.push(WARN_UNVERSIONED.replace("%s", old.join(", ")));
  const gone = removedCalls.filter(([use]) => use.test(text)).map(([, name, instead]) => `${name} (${instead})`);
  if (gone.length > 0) out.push(WARN_REMOVED_CALLS.replace("%s", gone.join(", ")));
  const actions = unknownActions(p);
  if (actions.length > 0) out.push(WARN_UNKNOWN_ACTION.replace("%s", () => actions.join(", ")));
  const names = unknownClasses(p);
  if (names.length > 0) out.push(WARN_UNKNOWN_CLASS.replace("%s", names.join(", ")));
  return out;
}

/** command.NextCheckLine: the line artifact.attach and page.open end with, their static checks' count and page.check next. */
export function nextCheckLine(path: string, warnings: number): string {
  const w = warnings === 0 ? "no warnings" : warnings === 1 ? "1 warning" : `${String(warnings)} warnings`;
  return `static checks: ${w}; next: code-foundry page.check ${path} to see what it does when it runs`;
}

/** What a check of a page found (command.CheckPageResult), as far as page.check's text and JSON read it. */
export interface CheckedPage {
  path: string;
  width: number;
  threadId: string;
  png: Uint8Array;
  report?: {
    failure: string;
    loaded: boolean;
    settled: boolean;
    settleMs: number;
    height: number;
    pageHeight: number;
    resized: boolean;
    loader: string;
    busy: number;
    calls: number;
    storageWrites: number;
    shotError: string;
    problems: { kind: string; message: string; where: string; call: string; code: string; count: number }[];
  };
}

/** PageCheckFailed: the page did not render or load, or a problem. */
export function pageCheckFailed(r: CheckedPage["report"]): boolean {
  return !r || r.failure !== "" || !r.loaded || r.problems.length > 0;
}

const plural = (n: number, word: string) => (n === 1 ? `1 ${word}` : `${String(n)} ${word}s`);

/** problemText: one problem as a line. */
function problemText(p: NonNullable<CheckedPage["report"]>["problems"][number]): string {
  const at = p.where ? ` at ${p.where}` : "";
  switch (p.kind) {
    case "script":
      return `error${at}: ${p.message}`;
    case "rejection":
      return `unhandled rejection${at}: ${p.message}`;
    case "loader":
      return p.message;
    case "resource":
      return `did not load: ${p.where}`;
    case "bridge":
      return `${p.call}: ${p.code}: ${p.message.startsWith(`${p.call}: `) ? p.message.slice(p.call.length + 2) : p.message}`;
    case "unsupported":
      return `${p.call}: ${p.message}`;
  }
  return p.message + at;
}

/** clip: at most 8 lines and 600 characters. */
function clipProblem(text: string): string {
  let s = text.trim();
  let cut = false;
  const lines = s.split("\n");
  if (lines.length > 8) {
    s = lines.slice(0, 8).join("\n");
    cut = true;
  }
  const r = Array.from(s);
  if (r.length > 600) {
    s = r.slice(0, 600).join("");
    cut = true;
  }
  return cut ? `${s} …` : s;
}

/** FormatPageCheck: page.check's text. shotPath is where the CLI writes the PNG ("" for none asked). */
export function formatPageCheck(res: CheckedPage, shotPath: string): string {
  const r = res.report;
  const path = res.path;
  if (!r) return `checked ${path}: the app sent no report`;
  const settle = `${(r.settleMs / 1000).toFixed(1)} s`;
  const shape = `${String(res.width)} px wide, card ${String(r.height)} px tall`;
  const n = r.problems.reduce((sum, p) => sum + Math.max(p.count, 1), 0);
  let b: string;
  if (r.failure !== "") b = `checked ${path}: not rendered: ${r.failure}`;
  else if (!r.loaded) b = `checked ${path}: the page did not load in ${settle}`;
  else if (n === 0) b = `checked ${path}: loaded, no errors (settled in ${settle}; ${shape})`;
  else b = `checked ${path}: ${plural(n, "problem")} (settled in ${settle}; ${shape})`;
  for (const p of r.problems) {
    b += `\n- ${clipProblem(problemText(p)).replaceAll("\n", "\n  ")}`;
    if (p.count > 1) b += ` (${String(p.count)} times)`;
  }
  if (r.loader === "running") b += "\nthe TSX loader (/cf/v1/jsx.js) had not finished its scripts";
  if (!r.settled && r.failure === "") {
    b += `\nstill busy when the check stopped at ${settle}`;
    if (r.busy > 0) b += `: ${plural(r.busy, "call")} waiting`;
  }
  if (r.loaded && r.pageHeight > r.height + 1) {
    b += r.resized ? `\nthe page is ${String(r.pageHeight)} px tall; the card shows ${String(r.height)} px of it and scrolls` : `\nthe page is ${String(r.pageHeight)} px tall but its card stays ${String(r.height)} px: load ${BRIDGE} and the card follows the page`;
  }
  if (r.storageWrites > 0) b += `\n${plural(r.storageWrites, "cf.storage write")} on load (kept in the check, not saved)`;
  if (res.threadId) b += `\nacted for thread ${res.threadId}`;
  if (shotPath !== "") {
    if (res.png.length > 0) b += `\nscreenshot: ${shotPath} (${String(res.width)} by ${String(r.height)} CSS px)`;
    else if (r.shotError !== "") b += `\nno screenshot: ${r.shotError}`;
    else b += "\nno screenshot: the page was not drawn";
  }
  if (r.loaded) b += "\nonly what the page does as it loads ran: clicks and what they start were not tried";
  return b;
}

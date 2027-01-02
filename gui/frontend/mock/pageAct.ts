/**
 * A page's act, CommandService.Invoke with the page and the gesture, and the answer to its
 * question, Invoke with the page and an answer (internal/api page_act.go, page_asks.go).
 */
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { pageOperations } from "../src/api/pageOperations";
import { CallOrigin, type InvokeCommandRequest, type InvokeCommandResponseSchema } from "../src/gen/codefoundry/v1/command_pb";
import type { PageRef } from "../src/gen/codefoundry/v1/data_pb";
import { checkedArgs, running, type Outcome, type Run } from "./artifactActions";
import { authorized, resolvedPage } from "./artifactResources";
import { goQuote } from "./invoke";
import { isPluginCommand, pageCommandArgs, pluginCommand } from "./pageCommand";
import { pageCallError, pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { actSettled } from "./pageWatches";
import type { PageCaller } from "./pageResources";
import type { MockClients } from "./clients";
import type { World } from "./world";
import { upfront as upfrontOf } from "./appDialogs";

/** What a page's act says up front, with a refusal of it (ask for a command without a dialog, ask
 * and yes together) as the daemon answers a page: as the command's refusal (pageCallError). */
function upfront(name: string, ask: boolean, yes: boolean, pick: boolean) {
  try {
    return upfrontOf(name, ask, yes, pick);
  } catch (err) {
    throw pageCallError(err);
  }
}

type Response = MessageInitShape<typeof InvokeCommandResponseSchema>;

const GAP = 5_000, NOES = 3;

/** `page` is whose count it is in, `who` the page that may answer it. `pressed`: a plugin's page, which asks
 * only after a press that a no ends, so its noes hold nothing back (internal/api pageAsker). `window`: the one
 * that shows its question, whose going ends it ("" for one not named: the last window's). */
interface Ask { page: string; who: string; pressed: boolean; caller: string; name: string; window: string; run: Run; check: () => void; end: () => void;
  /** The page as the app names it when its question ended because its window was away (askFrom.name). */
  label: string }

/** The acts of pages and their questions, in memory as the daemon keeps them: each waits for the user's answer,
 * however long they take, while its window is open (pageAsks.prune). */
export function pageActs(world: World) {
  const asks = new Map<string, Ask>();
  // A fake world with no windows (a test's) keeps its questions as a daemon without them does (pageAsks.windows nil).
  const clients = world.clients as MockClients | undefined;
  const shown = (window: string): boolean => !clients || (window ? clients.kept().includes(window) : clients.kept().length > 0);
  const counts = new Map<string, { open: string; noes: number[] }>();
  // One call of the same at a time, and 8 of a document (internal/api artifactActions.begin).
  const active = new Map<string, Set<string>>();

  const count = (page: string) => {
    const c = counts.get(page) ?? { open: "", noes: [] };
    counts.set(page, c);
    const now = Date.now();
    c.noes = c.noes.filter((at) => now - at < 60_000);
    return c;
  };
  const close = (id: string, a: Ask) => {
    asks.delete(id);
    const c = counts.get(a.page);
    if (c?.open === id) c.open = "";
  };
  const said = (a: Ask) => {
    if (!a.pressed) count(a.page).noes.push(Date.now());
    a.end();
  };

  // pageAsks.prune: a window that goes and does not come back within the grace ends its questions, as a no,
  // and is told, should it come back later still.
  if (clients) void (async () => {
    const changes = clients.changes.subscribe(new AbortController().signal);
    while (!(await changes.next()).done) {
      for (const [id, a] of asks) {
        if (!shown(a.window)) {
          close(id, a);
          world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id, window: a.window, said: `The question from ${a.label} closed while this window was away.` } } } });
          said(a);
        }
      }
    }
  })();

  /** What the act did, or its question as asked; end lets go of what it held, once it is done. */
  function settle(a: Ask, out: Outcome, afterYes: boolean): Response {
    const { page, caller, end } = a;
    const q = out.question;
    if (!q) {
      end();
      const { message = "", dataJson = "", exitCode = 0, layoutRevision, layoutTab, undoJson } = out.result ?? {};
      // The tab and the undo are the window's, which gives the page its data alone.
      return { message, resultJson: dataJson, exitCode, ...(layoutTab && layoutRevision !== undefined && { layoutRevision, layoutTab }), ...(undoJson && { undoJson }) };
    }
    const c = count(page), now = Date.now();
    if (!shown(a.window)) {
      end();
      throw new ConnectError("the window that showed the page closed before its question opened", Code.Unavailable);
    }
    const last = c.noes.at(-1), third = c.noes.at(-NOES);
    const wait = Math.max(last === undefined ? 0 : last + GAP - now, c.noes.length >= NOES && third !== undefined ? third + 60_000 - now : 0);
    const why = c.open ? "this page already has a question open; wait for the answer"
      : wait > 0 && !afterYes ? `this page is asking too often; ask again in ${String(Math.ceil(wait / 1000))} s` : "";
    if (why) {
      end();
      throw pageCallError(pageReadFailed(why, "unavailable"));
    }
    const id = "pq-" + randomUUID();
    asks.set(id, a);
    c.open = id;
    return { asked: { ...q, id, caller } };
  }

  /** What the act did, with what the watches of `session` must show first (page_settled.go), or its question. */
  async function step(a: Ask, yes: boolean, session: string, signal: AbortSignal): Promise<Response> {
    let out: Outcome;
    const began = Date.now();
    try {
      out = await a.run(yes, signal);
      if (out.question) a.check();
    } catch (err) {
      a.end();
      throw pageCallError(err);
    }
    // Done, and the user hears of it: a page that went meanwhile, or is no longer trusted, gets no more (page_act.go htmlStep).
    if (!out.question && out.result?.dataJson) {
      try {
        a.check();
      } catch {
        out = { result: { ...out.result, dataJson: "" } };
      }
    }
    const res = settle(a, out, yes);
    if (res.asked) return res;
    const settled = await actSettled(world, session, a.who, began, a.name);
    return settled === undefined ? res : { ...res, settled };
  }

  return {
    /** A new home, as a daemon on it starts: no question open and no no counted. */
    reset() {
      asks.clear();
      counts.clear();
      active.clear();
    },
    /** A plugin's page's act, as the caller that the plugin store says it is: in its mount's context. A refusal is
     * a rejection, as the RPC's is. */
    async actPlugin(caller: PageCaller, { instance, binding }: { instance: string; binding: string }, req: Pick<InvokeCommandRequest, "name" | "argsJson" | "yes" | "context"> & { ask?: boolean; pick?: boolean; settle?: string; window?: string; overPageDialog?: boolean }, signal: AbortSignal): Promise<Response> {
      if (req.context?.activeThreadId) throw new ConnectError("a plugin's page acts in its own context, which names its thread", Code.InvalidArgument);
      const plugin = caller.view.split("/")[0] ?? "";
      const args = checkedArgs(req.name, req.argsJson, caller.thread, plugin, req.ask ?? false);
      // The window's page act comes after the page's click (pageGesture).
      // The app's dialog that an ask opens goes with the mount, which is checked again at the answer.
      const dialogCaller = { name: plugin, plugin, still: caller.check, ...(req.window && { window: req.window }), ...(req.overPageDialog && { overOwnDialog: true }) };
      const run = running(world, req.name, args, { origin: CallOrigin.PLUGIN, activeThreadId: caller.thread ?? "", ...(caller.file && { viewFile: caller.file }), ...(caller.tab && { viewTab: caller.tab }), afterClick: true, dialogCaller }, upfront(req.name, req.ask ?? false, req.yes, req.pick ?? false));
      // One open question for each mount, and no wait after a no.
      const who = instance + "\0" + binding;
      return step({ page: "plugin\0" + who, who, pressed: true, caller: plugin, label: plugin, name: req.name, window: req.window ?? "", run, check: caller.check, end: () => {} }, false, req.settle ?? "", signal);
    },
    async act(ref: PageRef, req: InvokeCommandRequest, signal: AbortSignal): Promise<Response> {
      const page = ref.page;
      if (page.case === "plugin") return this.actPlugin(world.plugins.pageCaller(page.value, req.name, false, true), page.value, req, signal);
      if (page.case !== "html") throw new ConnectError("no page named", Code.InvalidArgument);
      const doc = resolvedPage(page.value);
      const spec = pageOperations.get(req.name);
      const command = isPluginCommand(req.name);
      if (!command && (!spec || spec.kind === "read" || spec.pluginPagesOnly)) throw pageReadRefused(`${goQuote(req.name)} is no action that a page has`);
      const check = () => { if (!authorized(world, doc)) throw new ConnectError("refused", Code.PermissionDenied); };
      check();
      const thread = actingThread(world, doc.path, req.context?.activeThreadId ?? "");
      const caller = "Page " + JSON.stringify(basename(doc.path));
      // The app's dialog that an ask opens checks the page again at the answer: its trust, and the
      // thread that it acts for, read then.
      const dialogCaller = { name: caller, page: basename(doc.path), document: doc.documentId || doc.path, ...(req.window && { window: req.window }), ...(req.overPageDialog && { overOwnDialog: true }), still: () => {
        check();
        if (actingThread(world, doc.path, req.context?.activeThreadId ?? "") !== thread) throw new Error("the thread that it acts for changed");
      } };
      let args: object, run: Run;
      if (command) {
        const given = pageCommandArgs(req.name, req.argsJson);
        args = given;
        run = pluginCommand(world, req.name, given, thread, upfront(req.name, req.ask, req.yes, req.pick));
      } else {
        const checked = checkedArgs(req.name, req.argsJson, undefined, undefined, req.ask);
        args = checked;
        run = running(world, req.name, checked, { origin: CallOrigin.PAGE, activeThreadId: thread, afterClick: true, dialogCaller }, upfront(req.name, req.ask, req.yes, req.pick));
      }
      const document = doc.documentId || doc.path;
      const key = req.name + JSON.stringify(args, Object.keys(args).sort());
      const calls = active.get(document) ?? new Set<string>();
      if (calls.has(key)) throw pageReadFailed("this action is already in progress", "unavailable");
      if (calls.size >= 8) throw pageReadFailed("too many pending actions", "too-many");
      active.set(document, calls);
      calls.add(key);
      const end = () => {
        calls.delete(key);
        if (!calls.size) active.delete(document);
      };
      return step({ page: "html\0" + doc.path, who: [doc.path, doc.artifactId, doc.documentId].join("\0"), pressed: false, caller, label: basename(doc.path), name: req.name, window: req.window, run, check, end }, false, req.settle, signal);
    },

    async answer(ref: PageRef, requestId: string, allow: boolean, session: string, signal: AbortSignal): Promise<Response> {
      const page = ref.page;
      const who = page.case === "plugin" ? page.value.instance + "\0" + page.value.binding
        : page.case === "html" ? (({ path, artifactId, documentId }) => [path, artifactId, documentId].join("\0"))(resolvedPage(page.value)) : "";
      const a = asks.get(requestId);
      const gone = () => new ConnectError("this page has no question open with that id: it was answered, or it ended", Code.NotFound);
      if (!a || a.who !== who) throw gone();
      close(requestId, a);
      // The daemon ends a question when the page's trust does; the mock finds that out here.
      try {
        a.check();
      } catch {
        said(a);
        throw gone();
      }
      if (!allow) {
        said(a);
        return {};
      }
      return step(a, true, session, signal);
    },
  };
}

/** The thread an HTML page acts for: named, while it is one of the page's owners and live, and else none. */
function actingThread(world: World, path: string, named: string): string {
  const thread = named ? world.threads.get(named) : undefined;
  if (!thread || thread.archivedAt !== null) return "";
  try {
    return world.pages.getPage(path).page.owners?.some((o) => o.threadId === named) ? named : "";
  } catch {
    return "";
  }
}

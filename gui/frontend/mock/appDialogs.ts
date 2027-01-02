/**
 * `ask` (internal/command/dialog.go): a call with ask opens the app's own dialog for an action,
 * with what the call gives filled in. The window in front is named in a ShowView with the
 * dialog's id, shows it, and answers by its own run of the command with `dialog` and `window`
 * (whose result is the answer), or with dialog.answered. The caller waits for that, except the
 * window itself and a thread, which nobody makes wait for the user.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import type { InvokeOut } from "./gitops";
import { userCancels } from "./questions";
import type { DialogCancelReason } from "../src/pagelib/operations";
import { callMs, pageOperations } from "../src/api/pageOperations";
import { askingThread, byUser, fromWindow, type CallContext, type DialogCaller } from "./invoke";
import { WindowDialogEnded } from "./windowDialogs";
import type { World } from "./world";

/** AppDialog: a command's dialog in the app. */
export interface MockAppDialog {
  /** The ShowView name that opens it. */
  view: string;
  /** The dialog as the user knows it, in the errors. */
  name: string;
  /** The read that shows what came of the dialog once its work outlasts the call. */
  shows: string;
  /** A thread's call opens it too, without waiting, in a window that shows the thread. */
  threads?: boolean;
  /** What the call gives as the dialog takes it; undefined: each argument given, as it came. */
  params?: (world: World, call: CallContext, values: Record<string, string>) => Record<string, string> | Promise<Record<string, string>>;
  /** The answer for what dialog.answered --value names, with the params that opened it; undefined: the dialog ends with a run of its command. */
  resolve?: (world: World, value: string, params: Record<string, string>) => Promise<InvokeOut>;
  /** The command's picker, which pick opens in place of ask: the user's pick is the answer, and nothing opens (AppDialog.Pick). */
  pick?: boolean;
  /** Guarded: the page that asks is checked again at the user's answer: one that changed closes the dialog, and nothing runs. */
  guarded?: boolean;
  /** The answer when the user closes it, for a dialog whose close is an answer (picker.show's): how they closed it (AppDialog.Closed). */
  closed?: (reason: DialogCancelReason) => InvokeOut;
  /** The answer when the window finds nothing to ask by the time it would show it, from the params that opened it (AppDialog.Nothing). */
  nothing?: (params: Record<string, string>) => InvokeOut;
}

/**
 * NothingToAsk is what params throws when there is nothing to ask the user, with the call's answer:
 * ok, as a run with nothing to do answers, and no dialog opens (NothingToAsk in dialog.go).
 */
export class NothingToAsk extends Error {
  constructor(readonly result: InvokeOut) {
    super(`nothing to ask: ${result.message}`);
  }
}

/** The pages that wait for a Guarded dialog, by its id: their check at the answer. */
const guards = new Map<string, DialogCaller & { still: () => void }>();

/**
 * DialogCaller.said: what the window tells the user when the caller's dialog closes because the
 * caller went (or changed); "" for the user's own terminal.
 */
export function callerSaid(caller: DialogCaller | undefined, changed: boolean): string {
  if (caller?.page) return `${caller.page} ${changed ? "changed" : "closed"}, so its question closed.`;
  if (caller?.name) return `${caller.name} stopped, so its question closed.`;
  return "";
}

/** DialogCaller.away: what the window tells the user when its dialog closed because it was away too long. */
function callerAway(caller: DialogCaller | undefined, d: MockAppDialog): string {
  const who = caller?.page || caller?.name;
  if (who) return `The question from ${who} closed while this window was away.`;
  return `${d.name.charAt(0).toUpperCase()}${d.name.slice(1)} closed while this window was away.`;
}

/** dialogWork: how long the caller waits for the work that the user starts in the dialog of command `name`. */
const dialogWorkMs = (name: string) => pageOperations.get(name)?.takesMs ?? callMs;

/** pageGone: the refusal of an answer to a Guarded dialog whose page went or changed, or that nobody waits for. */
const pageGone = (d: MockAppDialog, why: string) =>
  d.pick
    ? failed("unavailable", `the page that asked for ${d.name} has gone or changed before the user picked, so it was told nothing: ${why}`)
    : failed("unavailable", `the page that asked for ${d.name} has gone or changed before the user answered, so nothing ran: ${why}`);

/**
 * How a dialog ended: the result of the run of its command, the value of dialog.answered done, or
 * the user's no; or the window shows it already (busy), or opened it for a thread (shown).
 */
/**
 * declined with why: the window could not show the dialog, which is no act of the user's
 * (couldNotShow); with lastRefusal: the user closed it after its last run was refused, as it
 * says. refused: the user answered a guarded dialog after its page went or changed. gone: what
 * the dialog asked about went, or another run did it, while it showed, in the window's words.
 * nothing: the window found nothing to ask by the time it would show it.
 */
export type DialogAnswer =
  | { result: InvokeOut }
  | { value: string }
  | { declined: true; why?: string; lastRefusal?: string; reason?: DialogCancelReason }
  | { busy: true }
  | { shown: true }
  | { refused: Error }
  | { gone: string }
  | { nothing: true };

/** threadAckWait: how long a thread's ask waits for the window to say that it showed the dialog. */
const threadAckMs = 10_000;

const dialogs = new Map<string, MockAppDialog>();

/** The dialogs that callers wait for, by id: a run's own (picker.show) as well as its command's. */
const shownDialogs = new Map<string, MockAppDialog>();

/** Gives command `name` its dialog (Command.Dialog). */
export function appDialog(name: string, d: MockAppDialog): void {
  dialogs.set(name, d);
}

/** The dialog of command `name`, if it has one. */
export function dialogOf(name: string): MockAppDialog | undefined {
  return dialogs.get(name);
}

const failed = (why: "unavailable" | "not-applicable" | "declined" | "cancelled" | "too-many" | "running" | "gesture", message: string) => new CommandError("unavailable", message, true, { why });

/** mayAsk: refuses a call with ask that the command or the caller does not take. */
export function mayAsk(name: string, call: CallContext, yes: boolean): void {
  const d = dialogs.get(name);
  if (!d) throw new CommandError("invalid", `${name} has no dialog in the app: give its arguments`);
  if (d.pick) throw new CommandError("invalid", `${name} has the user pick, which pick asks for: pass pick`);
  if (yes) throw new CommandError("invalid", "ask opens the dialog, where the user answers: leave out yes");
  if (fromWindow(call) || byUser(call)) return;
  if (call.origin === CallOrigin.PAGE || call.origin === CallOrigin.PLUGIN) {
    if (call.afterClick) return;
    throw failed("gesture", `ask opens ${d.name}, which a page or a plugin's view does only from the user's click or key press: start it in the handler, before slow awaits. A plugin's backend gives the arguments`);
  }
  if (askingThread(call)) {
    if (d.threads) return;
    throw failed("not-applicable", `a thread does not open ${d.name}, which is the user's to start: give its arguments, or tell the user what to do in the app`);
  }
  throw failed("not-applicable", `ask opens ${d.name}, which only the app, the user's own terminal, a plugin's view and a trusted page do`);
}

/**
 * The answer of a call that passes ask (InvokeCommandRequest.ask) or pick (.pick): "ask", "pick",
 * or false without either. With a yes too it is refused, after a command without a dialog or
 * picker; pick is checked first, and says what is wrong with the two together (registry.go).
 */
export function askAnswer(name: string, ask: boolean, yes: boolean, pick = false): "ask" | "pick" | false {
  const d = dialogs.get(name);
  if (pick) {
    if (!d?.pick) throw new CommandError("invalid", `${name} has no picker in the app: thread.goto, file.goto and pr.goto have one`);
    if (ask) throw new CommandError("invalid", "pick answers with what the user picks, and ask opens a dialog: pass one");
    if (yes) throw new CommandError("invalid", "pick has the user pick: leave out yes");
    return "pick";
  }
  if (!ask) return false;
  if (!d) throw new CommandError("invalid", `${name} has no dialog in the app: give its arguments`);
  if (d.pick) throw new CommandError("invalid", `${name} has the user pick, which pick asks for: pass pick`);
  if (yes) throw new CommandError("invalid", "ask opens the dialog, where the user answers: leave out yes");
  return "ask";
}

/**
 * What a page's act says up front (plugin.Upfront): its own yes (true), ask, pick, or neither. Ask
 * or pick with a yes is refused as for any caller.
 */
export type Upfront = boolean | "ask" | "pick";

export function upfront(name: string, ask: boolean, yes: boolean, pick = false): Upfront {
  return askAnswer(name, ask, yes, pick) || yes;
}

/** The invoke answer of a page's act: the user's yes to its question, else what it said up front. */
export function upfrontAnswer(yes: boolean, said: Upfront): boolean | "yes" | "ask" | "pick" {
  return yes || (said === "ask" || said === "pick" ? said : said && "yes");
}

/**
 * mayPick: who may have the user pick, after askAnswer's checks of the command: the user's own
 * terminal, and a page or plugin's view after a click; not the window, which opens the picker
 * itself, nor a thread, which reads the lists.
 */
export function mayPick(name: string, call: CallContext): void {
  const d = dialogs.get(name);
  if (!d?.pick) throw new CommandError("invalid", `${name} has no picker in the app: thread.goto, file.goto and pr.goto have one`);
  if (fromWindow(call)) throw new CommandError("invalid", `the window opens ${d.name} itself: leave out pick`);
  if (byUser(call)) return;
  if (askingThread(call)) throw failed("not-applicable", `a thread does not have the user pick in ${d.name}: read the list it would show, or ask the user`);
  if (call.origin === CallOrigin.PAGE || call.origin === CallOrigin.PLUGIN) {
    if (call.afterClick) return;
    throw failed("gesture", `pick opens ${d.name}, which a page or a plugin's view does only from the user's click or key press: start it in the handler, before slow awaits`);
  }
  throw failed("not-applicable", `pick opens ${d.name}, which only the user's own terminal, a plugin's view and a trusted page do`);
}

const isPublic = (arg: string) => arg !== "dialog" && arg !== "window";

/** openDialog: the window and a thread open the dialog and go on, anybody else waits for the user's answer there. */
export async function openDialog(world: World, name: string, call: CallContext, values: Record<string, string>): Promise<InvokeOut> {
  const d = dialogs.get(name);
  if (!d) throw new CommandError("invalid", `${name} has no dialog in the app: give its arguments`);
  let params: Record<string, string>;
  try {
    params = d.params ? await d.params(world, call, values) : Object.fromEntries(Object.entries(values).filter(([k]) => isPublic(k) && (call.given?.has(k) ?? true)));
  } catch (err) {
    if (err instanceof NothingToAsk) return err.result;
    throw err;
  }
  if (fromWindow(call)) return world.emitTo({ intent: { case: "showView", value: { name: d.view, params } } }).cliResult(call);
  const thread = askingThread(call);
  if (thread) {
    if (world.clients.windows() === 0 || !world.logs.viewed(thread)) {
      throw failed("unavailable", `no app window shows this thread to open ${d.name} in: give its arguments, or tell the user what to do in the app`);
    }
    return ackDialog(world, name, d, call, params);
  }
  return waitDialog(world, name, d, call, params);
}

/** couldNotShow: the window's answer that it could not show the dialog, for the reason it gives. */
const couldNotShow = (d: MockAppDialog, why = "") => failed("unavailable", `the app's window could not show ${d.name}${why ? `: ${why}` : ""}`);

/** goneError: the window's answer that what the dialog asked about went while it showed: cancelled, in its words alone. */
const goneError = (why: string) => failed("cancelled", why);

const busyError = (d: MockAppDialog) =>
  d.pick
    ? failed("too-many", "the user has the palette open, which the app leaves as it is: pick again once they are done with it")
    : failed("too-many", `the user has ${d.name} open already, which the app leaves as it is: ask again once they are done with it`);

/** ackDialog: a thread's ask, which waits only for the window to say that it showed the dialog. */
async function ackDialog(world: World, name: string, d: MockAppDialog, call: CallContext, params: Record<string, string>): Promise<InvokeOut> {
  const late = AbortSignal.timeout(threadAckMs);
  const signal = call.signal ? AbortSignal.any([call.signal, late]) : late;
  let shown = "";
  let ans: DialogAnswer;
  try {
    ans = await world.appDialogs.ask(
      (id, window) => {
        shown = id;
        world.emit({ intent: { case: "showView", value: { name: d.view, params: { ...params, ack: "true", id, window } } } });
      },
      signal,
      name,
    );
  } catch (err) {
    if (!(err instanceof WindowDialogEnded)) throw err;
    if (err.why === "cancelled") {
      // Forgotten, not closed: a slow window may show it by now, with the user at it.
      if (shown) world.appDialogs.close(shown);
      throw failed("unavailable", `the app did not answer within 10s whether it showed ${d.name}: it may still open there`);
    }
    if (err.why === "busy") throw failed("too-many", `the window in front shows ${d.name} for a caller already, which the user answers first`);
    throw failed("unavailable", `no app window is open to show ${d.name}: open the app (app.open), or give the arguments`);
  }
  if ("busy" in ans) throw busyError(d);
  if ("shown" in ans) return { message: `opened ${d.name} in the app; ${d.shows} shows what the user does there`, resultJson: "" };
  if ("gone" in ans) throw goneError(ans.gone);
  if ("nothing" in ans && d.nothing) return d.nothing(params);
  // Nobody waits for the user here: a decline is the window that could not show it.
  throw couldNotShow(d, "declined" in ans ? ans.why : "");
}

/** waitDialog: has the window in front show d, a dialog of command `name` or of its run, and waits for the user there. */
export async function waitDialog(world: World, name: string, d: MockAppDialog, call: CallContext, params: Record<string, string>): Promise<InvokeOut> {
  let shown = "", shownIn = "";
  let ans: DialogAnswer;
  const caller = call.dialogCaller;
  if (d.guarded && caller?.name) params = { ...params, caller: caller.name };
  // The caller that goes first closes the dialog, unless the user started its work there. The mock
  // sees a caller go only as its call's end, which the window gave up itself: nothing to say then.
  const end = () => {
    if (shown && world.appDialogs.close(shown)) {
      world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id: shown, window: shownIn, said: "" } } } });
    }
  };
  try {
    ans = await world.appDialogs.ask(
      (id, window) => {
        shown = id;
        shownIn = window;
        shownDialogs.set(id, d);
        if (d.guarded && caller?.still) guards.set(id, { ...caller, still: caller.still });
        world.emit({ intent: { case: "showView", value: { name: d.view, params: { ...params, id, window } } } });
      },
      call.signal,
      name,
      dialogWorkMs(name),
    );
  } catch (err) {
    if (!(err instanceof WindowDialogEnded)) throw err;
    switch (err.why) {
      case "no-window":
        throw failed("unavailable", `no app window is open to show ${d.name}: open the app (app.open), or give the arguments`);
      case "busy":
        throw failed("too-many", `the window in front shows ${d.name} for a caller already, which the user answers first`);
      case "gone":
        // A window that comes back after all closes the dialog, with a word of why.
        world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id: shown, window: shownIn, said: callerAway(caller, d) } } } });
        throw failed("unavailable", `the window closed before the user answered ${d.name}`);
      case "running":
        throw failed("running", `what the user started in ${d.name} is still running, and goes on: ${d.shows} shows it once it is done`);
      case "cancelled": {
        end();
        throw new ConnectError("context canceled", Code.Canceled);
      }
    }
  } finally {
    guards.delete(shown);
    shownDialogs.delete(shown);
  }
  if ("refused" in ans) throw ans.refused;
  if ("gone" in ans) throw goneError(ans.gone);
  if ("nothing" in ans && d.nothing) return d.nothing(params);
  // The caller hears what the user saw last: still the user's no, with its reason.
  if ("declined" in ans && ans.lastRefusal) throw failed("declined", `the user closed ${d.name} after its last try was refused: ${ans.lastRefusal}`);
  if ("declined" in ans && d.closed && !ans.why && !ans.lastRefusal) return d.closed(ans.reason ?? "close");
  if ("declined" in ans && ans.why) throw couldNotShow(d, ans.why);
  if ("declined" in ans) throw failed("declined", `the user closed ${d.name}`);
  if ("busy" in ans) throw busyError(d);
  if ("result" in ans) return ans.result;
  if (d.resolve && "value" in ans) return d.resolve(world, ans.value, params);
  throw couldNotShow(d);
}

/**
 * fromDialog and runFromDialog: the window's run of a command from the dialog that a caller waits
 * for answers that caller once it ran. undefined for any other run, and for an id that the daemon
 * does not know (it restarted, or the window's dialogs were pruned): that is an ordinary run, so
 * that what the user typed is saved. An id open for another command or window is refused.
 */
export function runFromDialog(world: World, name: string, values: Record<string, string>, run: () => Promise<InvokeOut>): Promise<InvokeOut> | undefined {
  const d = dialogs.get(name);
  if (!d || d.resolve || (values.dialog === undefined && values.window === undefined)) return undefined;
  const id = values.dialog ?? "", window = values.window ?? "";
  const open = world.appDialogs.of(id);
  // A Guarded dialog's page may have gone: refused.
  if (!open && d.guarded) throw pageGone(d, "nothing waits for the answer");
  if (!open) return undefined;
  if (open.of !== name || open.window !== window) throw new CommandError("invalid", `no dialog of ${name} is open in that window`);
  stillThere(world, d, id, window);
  world.appDialogs.started(id, window, true);
  return run().then(
    (out) => {
      // A caller that went no longer hears it: what the dialog did is done all the same.
      world.appDialogs.answered(id, window, { result: out });
      return out;
    },
    (err: unknown) => {
      world.appDialogs.started(id, window, false);
      throw err;
    },
  );
}

/**
 * stillThere (dialog.go): the page that waits for the Guarded dialog id is checked at the user's
 * answer, a run of its command or what they made or picked there. One that went or changed ends
 * the dialog with the refusal, and it closes with a word to the user.
 */
function stillThere(world: World, d: MockAppDialog, id: string, window: string): void {
  const guard = guards.get(id);
  if (!guard) return;
  try {
    guard.still();
  } catch (err) {
    const refused = pageGone(d, err instanceof Error ? err.message : String(err));
    world.appDialogs.answered(id, window, { refused });
    world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id, window, said: callerSaid(guard, true) } } } });
    throw refused;
  }
}

/** dialog.answered: the window's answer to a dialog that a call with ask had it show, other than a run of its command. */
export function dialogAnswered(world: World): CommandEntry {
  return verb("dialog.answered", {
    run: (_ctx, a) => {
      const id = a.dialog ?? "", window = a.window ?? "";
      // A plugin's question (questions.ts) is answered here too.
      if (world.questions.answered(id, window, a.answer ?? "", a.value ?? "")) return Promise.resolve({ message: "", resultJson: "" });
      const open = world.appDialogs.of(id);
      if (open?.window !== window) throw new ConnectError("no dialog of the app waits for that answer: its caller stopped waiting", Code.FailedPrecondition);
      switch (a.answer) {
        case "started":
        case "stopped":
          world.appDialogs.started(id, window, a.answer === "started");
          return Promise.resolve({ message: "", resultJson: "" });
        case "declined": {
          const value = a.value?.trim() ?? "";
          // For a dialog whose close is an answer, the value is how the user closed it.
          const reason = shownDialogs.get(id)?.closed ? userCancels.find((r) => r === value) : undefined;
          world.appDialogs.answered(id, window, { declined: true, ...(reason ? { reason } : value && { why: value }) });
          return Promise.resolve({ message: "", resultJson: "" });
        }
        case "refused":
          if (!a.value?.trim()) throw new CommandError("invalid", "refused names the refusal the user saw");
          world.appDialogs.answered(id, window, { declined: true, lastRefusal: a.value.trim() });
          return Promise.resolve({ message: "", resultJson: "" });
        case "gone":
          if (!a.value?.trim()) throw new CommandError("invalid", "gone names what went, which the caller hears");
          world.appDialogs.answered(id, window, { gone: a.value.trim() });
          return Promise.resolve({ message: "", resultJson: "" });
        case "nothing":
          // By the command: a thread's ask (ackDialog) keeps no dialog in shownDialogs.
          if (!dialogs.get(open.of)?.nothing) throw new CommandError("invalid", `invalid argument: answer: the dialog of ${open.of} always has something to ask`);
          world.appDialogs.answered(id, window, { nothing: true });
          return Promise.resolve({ message: "", resultJson: "" });
        case "busy":
          world.appDialogs.answered(id, window, { busy: true });
          return Promise.resolve({ message: "", resultJson: "" });
        case "shown":
          world.appDialogs.answered(id, window, { shown: true });
          return Promise.resolve({ message: "", resultJson: "" });
      }
      const of = open.of;
      const d = shownDialogs.get(id) ?? dialogs.get(of);
      if (!d?.resolve) throw new CommandError("invalid", `the dialog of ${of} answers with its own run of ${of}`);
      if (!(a.value ?? "").trim()) throw new CommandError("invalid", "done names what the dialog made");
      stillThere(world, d, id, window);
      world.appDialogs.answered(id, window, { value: a.value ?? "" });
      return Promise.resolve({ message: "", resultJson: "" });
    },
  });
}

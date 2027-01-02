/**
 * A question to the user, dialog.show (internal/command/dialog_show.go): a title, a line under it, a
 * text in Markdown, a notice and its buttons, in the app's own dialog. The questions wait in one
 * line, and one at a time goes to the window in front, the oldest first: with no window open it
 * waits for one, and when its window goes it is first in line again. A page's question while its own
 * dialog is on top (DialogCaller.overOwnDialog, which the window says) is that dialog's child: it
 * opens over it at once in the page's window, outside the line, and ends with that window. The
 * answer is resolved with the button the user pressed (dialog.answered done), or cancelled with how
 * they closed it (declined and the reason), which is no error. A plugin has one question open at a
 * time, and so has a page; a backend whose question the user closed asks no other for a minute,
 * unless the user runs one of its commands. The mock sees a caller go only as its call's end.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import type { DialogButton, DialogCancelReason, QuestionResult } from "../src/pagelib/operations";
import type { MockClients } from "./clients";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import type { CallContext, DialogCaller } from "./invoke";
import { MockWindowDialogs, WindowDialogEnded } from "./windowDialogs";
import type { World } from "./world";

/** The longest title, subtitle, text, notice and label, in characters, and the most buttons (dialog_show.go). */
const maxTitle = 80, maxSubtitle = 120, maxText = 2000, maxNotice = 300, maxLabel = 40, maxButtons = 3;

/** closedQuiet: how long after the user closed a backend's question its plugin's backend may not ask another. */
const closedQuiet = 60_000;

/** hidden (asks.go): a character that the user would not see. */
const hidden = /[\p{Cf}\u2028\u2029]|(?![\n\t])\p{Cc}/u;

const tones = ["info", "success", "warning", "error"];

/** userCancels: how a window says that the user closed a question, or a pick (appDialogs.ts). */
export const userCancels: readonly DialogCancelReason[] = ["cancel", "close", "escape", "outside"];

const failed = (why: "unavailable" | "not-applicable" | "too-many" | "gesture", message: string) => new CommandError("unavailable", message, true, { why });

/** A window's answer to a question: the button the user pressed, or how they closed it. */
type Reply = { button: string } | { reason: DialogCancelReason };

interface Waiting {
  owner: string;
  /** Its windowdialog id while it is out. */
  id: string;
}

/** DialogCaller.owner: a plugin's pages and backend ask as one, a page as its document. */
const ownerOf = (c: DialogCaller | undefined) => c?.plugin ? "plugin:" + c.plugin : c?.document ? "page:" + c.document : c?.name ?? "";

/** DialogCaller.asker. */
const askerOf = (c: DialogCaller | undefined) => c?.name || c?.page || "the plugin";

export class MockQuestions {
  private readonly line: Waiting[] = [];
  private readonly over: Waiting[] = [];
  private readonly moved = new EventTarget();
  readonly dialogs: MockWindowDialogs<Reply>;
  /** The children, over a page's own dialog: one per window, apart from the line's. */
  readonly children: MockWindowDialogs<Reply>;
  private readonly buttons = new Map<string, readonly DialogButton[]>();
  /** When the user last closed a question of each plugin's backend, by its owner (closedQuiet). */
  private readonly closed = new Map<string, number>();

  constructor(private readonly clients: MockClients) {
    this.dialogs = new MockWindowDialogs<Reply>(clients);
    this.children = new MockWindowDialogs<Reply>(clients);
  }

  /** Questions.UserRan: the user ran one of plugin's commands, so its backend may ask again at once. */
  userRan(plugin: string): void {
    this.closed.delete("plugin:" + plugin);
  }

  /** Questions.ask: the button pressed, or how the user closed it. */
  async ask(world: World, caller: DialogCaller | undefined, params: Record<string, string>, buttons: readonly DialogButton[], signal?: AbortSignal): Promise<Reply> {
    const owner = ownerOf(caller);
    const at = this.closed.get(owner);
    if (at !== undefined && caller?.backend && Date.now() - at < closedQuiet) {
      throw failed("unavailable", `the user closed ${askerOf(caller)}'s last question a moment ago: a closed question means no, so do not ask it again`);
    }
    if ([...this.line, ...this.over].some((w) => w.owner === owner)) {
      throw failed("too-many", `${askerOf(caller)} has a question open already: ask the next one once the user has answered it`);
    }
    const mine: Waiting = { owner, id: "" };
    const child = caller?.overOwnDialog === true && !caller.backend && !!caller.window;
    const list = child ? this.over : this.line;
    list.push(mine);
    try {
      const reply = child ? await this.askOver(world, mine, caller, params, buttons, signal) : await this.askInLine(world, mine, params, buttons, signal);
      if ("reason" in reply && caller?.backend) this.closed.set(owner, Date.now());
      return reply;
    } finally {
      list.splice(list.indexOf(mine), 1);
      this.moved.dispatchEvent(new Event("moved"));
    }
  }

  private async askInLine(world: World, mine: Waiting, params: Record<string, string>, buttons: readonly DialogButton[], signal?: AbortSignal): Promise<Reply> {
    for (;;) {
      await this.turn(mine, signal);
      let window = "";
      try {
        return await this.dialogs.ask((id, w) => {
          window = w;
          this.show(world, mine, id, w, params, buttons, false);
        }, signal, "dialog.show");
      } catch (err) {
        if (!(err instanceof WindowDialogEnded)) throw err;
        const id = mine.id;
        if (err.why === "cancelled") {
          if (id && this.dialogs.close(id)) world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id, window, said: "" } } } });
          throw new ConnectError("context canceled", Code.Canceled);
        }
        // Its window went: first in line again, for the next window.
        if (id) world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id, window } } } });
      } finally {
        this.buttons.delete(mine.id);
        mine.id = "";
      }
    }
  }

  /** A child's turn: at once over the page's own dialog, in the page's window, and ends with it. */
  private async askOver(world: World, mine: Waiting, caller: DialogCaller | undefined, params: Record<string, string>, buttons: readonly DialogButton[], signal?: AbortSignal): Promise<Reply> {
    const window = caller?.window ?? "";
    try {
      return await this.children.ask((id, w) => {
        this.show(world, mine, id, w, params, buttons, true);
      }, signal, "dialog.show", 0, window);
    } catch (err) {
      if (!(err instanceof WindowDialogEnded)) throw err;
      const id = mine.id;
      if (err.why === "cancelled") {
        if (id && this.children.close(id)) world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id, window, said: "" } } } });
        throw new ConnectError("context canceled", Code.Canceled);
      }
      if (err.why === "busy") throw failed("too-many", "a question is open over that dialog already: ask the next one once the user has answered it");
      if (id) world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id, window } } } });
      throw failed("unavailable", `the window where ${askerOf(caller)} asked closed before the question was answered`);
    } finally {
      this.buttons.delete(mine.id);
      mine.id = "";
    }
  }

  private show(world: World, mine: Waiting, id: string, window: string, params: Record<string, string>, buttons: readonly DialogButton[], child: boolean): void {
    mine.id = id;
    this.buttons.set(id, buttons);
    world.emit({ intent: { case: "showView", value: { name: "dialog.show", params: { ...params, id, window, ...(child && { child: "true" }) } } } });
  }

  /** Waits until mine is first in line and a window is open. */
  private async turn(mine: Waiting, signal?: AbortSignal): Promise<void> {
    while (!(this.line[0] === mine && this.clients.front().length > 0)) {
      signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const stop = new AbortController();
        const go = () => {
          stop.abort();
          resolve();
        };
        this.moved.addEventListener("moved", go, { once: true, signal: stop.signal });
        signal?.addEventListener("abort", () => {
          stop.abort();
          reject(new ConnectError("context canceled", Code.Canceled));
        }, { once: true, signal: stop.signal });
        void (async () => {
          try {
            const changes = this.clients.changes.subscribe(stop.signal);
            if (!(await changes.next()).done) go();
          } catch {
            // Its watch ended with the wait.
          }
        })();
      });
    }
  }

  /** Questions.answered: undefined for an id that is no question's. */
  answered(id: string, window: string, answer: string, value: string): true | undefined {
    const buttons = id ? this.buttons.get(id) : undefined;
    if (!buttons) return undefined;
    const dialogs = this.dialogs.of(id) ? this.dialogs : this.children;
    if (dialogs.of(id)?.window !== window) throw new ConnectError("no question waits for that answer", Code.FailedPrecondition);
    if (answer === "done") {
      if (!buttons.some((b) => b.id === value)) throw new CommandError("invalid", `invalid --value: the question has no button "${value}"`);
      dialogs.answered(id, window, { button: value });
    } else if (answer === "declined") {
      // A window from before the reasons says none: the user's Cancel, as it was then.
      const reason = (value || "cancel") as DialogCancelReason;
      if (!userCancels.includes(reason)) throw new CommandError("invalid", `invalid --value: a question is declined with how the user closed it: [${userCancels.join(" ")}]`);
      dialogs.answered(id, window, { reason });
    } else {
      throw new CommandError("invalid", "invalid --answer: a question is answered with done and its button's id, or declined and how the user closed it");
    }
    return true;
  }
}

/** questionArgs: what the question shows, each checked as the user is to read it. */
function questionArgs(a: Record<string, string | undefined>, given: (name: string) => boolean): { params: Record<string, string>; buttons: DialogButton[] } {
  const title = (a.title ?? "").trim(), subtitle = (a.subtitle ?? "").trim(), text = (a.text ?? "").trim(), cancel = (a["cancel-label"] ?? "").trim();
  const invalid = (arg: string, why: string) => new CommandError("invalid", `invalid --${arg}: ${why}`);
  const shown = (arg: string, v: string) => {
    const c = hidden.exec(v)?.[0];
    if (c) throw invalid(arg, `it has a character that the user would not see (U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? ""}): write it so that they can read all of it`);
  };
  const line = (arg: string, v: string, most: number, why: string) => {
    if (/[\n\r]/.test(v)) throw invalid(arg, `${arg} is one line: ${why}`);
    if (Array.from(v).length > most) throw invalid(arg, `${arg} has at most ${String(most)} characters: ${why}`);
    shown(arg, v);
  };
  if (!title) throw invalid("title", "a question has a title");
  if (given("cancel-label") && !cancel) throw invalid("cancel-label", "Cancel's label says what closing keeps: leave it out for Cancel");
  if (Array.from(text).length > maxText) throw invalid("text", `a question's text has at most ${String(maxText)} characters`);
  line("title", title, maxTitle, "the text says the rest");
  line("subtitle", subtitle, maxSubtitle, "the text says the rest");
  line("cancel-label", cancel, maxLabel, "a button's label is short");
  shown("text", text);
  const params: Record<string, string> = { title, text };
  if (subtitle) params.subtitle = subtitle;
  if (cancel) params.cancelLabel = cancel;
  if (given("notice-tone") || given("notice-text")) {
    const tone = a["notice-tone"] ?? "", noticeText = (a["notice-text"] ?? "").trim();
    if (!tone) throw invalid("notice-tone", `a notice has a tone, [${tones.join(" ")}], with its text`);
    if (!tones.includes(tone)) throw invalid("notice-tone", `must be one of ${tones.join(", ")}`);
    if (!noticeText) throw invalid("notice-text", "a notice has a text, with its tone");
    line("notice-text", noticeText, maxNotice, "the question's text says the rest");
    params.notice = JSON.stringify({ tone, text: noticeText });
  }
  if (a.position === "center") params.position = "center";
  if (a["dismiss-on-outside-click"] === "false") params.dismissOnOutsideClick = "false";
  if (a["dismiss-on-escape"] === "false") params.dismissOnEscape = "false";
  let buttons: DialogButton[];
  try {
    buttons = JSON.parse(a.buttons ?? "") as DialogButton[];
  } catch (err) {
    throw invalid("buttons", `a JSON list of {id, label, destructive}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(buttons)) throw invalid("buttons", "a JSON list of {id, label, destructive}");
  if (buttons.length === 0 || buttons.length > maxButtons) throw invalid("buttons", `a question has 1 to ${String(maxButtons)} buttons; Cancel, which closes it, is the app's own`);
  const seen = new Set<string>();
  buttons = buttons.map((b: Partial<DialogButton>) => {
    const label = (b.label ?? "").trim();
    b.id ??= "";
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(b.id)) throw invalid("buttons", `a button's id is 1 to 64 letters, digits, dots, dashes or underscores: "${b.id}" is not`);
    if (seen.has(b.id)) throw invalid("buttons", `two buttons have the id "${b.id}"`);
    if (!label || /[\n\r]/.test(label)) throw invalid("buttons", `button "${b.id}" has a label of one line`);
    if (Array.from(label).length > maxLabel) throw invalid("buttons", `button "${b.id}"'s label has at most ${String(maxLabel)} characters`);
    shown("buttons", label);
    seen.add(b.id);
    return { id: b.id, label, ...(b.destructive && { destructive: true }) };
  });
  params.buttons = JSON.stringify(buttons);
  return { params, buttons };
}

/** mayQuestion: a plugin's backend and pages ask, and a trusted page after the user's click in it. */
function mayQuestion(call: CallContext): void {
  if (call.origin === CallOrigin.PLUGIN) return;
  if (call.origin === CallOrigin.PAGE && call.dialogCaller?.document) {
    if (call.afterClick) return;
    throw failed("gesture", "a page asks the user only from their click or key press in it: start it in the handler, before slow awaits");
  }
  // A thread's call, from its CLI (Context.Agent).
  if (call.callerThreadId) throw failed("not-applicable", "a thread asks the user in its conversation: dialog.show is for a plugin's backend and pages, and a trusted page");
  throw failed("not-applicable", "dialog.show is a question from a plugin's backend or pages, or a trusted page on screen");
}

/** dialog.show: a question to the user, from a plugin's backend or pages, or a trusted page. */
export function dialogShow(world: World): CommandEntry {
  return verb("dialog.show", {
    run: async (ctx, a) => {
      const call = ctx as CallContext;
      mayQuestion(call);
      const { params, buttons } = questionArgs(a, (name) => call.given?.has(name) ?? a[name] !== undefined);
      const reply = await world.questions.ask(world, call.dialogCaller, params, buttons, call.signal);
      const result: QuestionResult = "button" in reply ? { status: "resolved", data: { button: reply.button } } : { status: "cancelled", reason: reply.reason };
      return { message: "button" in reply ? `the user pressed ${reply.button}` : `the user closed the question (${reply.reason})`, resultJson: JSON.stringify(result) };
    },
  });
}

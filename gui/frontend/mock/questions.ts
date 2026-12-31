/**
 * A plugin's question, dialog.show (internal/command/dialog_show.go): a title, a text in Markdown
 * and its buttons, in the app's own dialog. The questions wait in one line, and one at a time goes
 * to the window in front, the oldest first: with no window open it waits for one, and when its
 * window goes it is first in line again. The answer is the id of the button the user pressed
 * (dialog.answered done), or that they closed it (declined), which is no error. A plugin has one
 * question open at a time. The mock sees a caller go only as its call's end.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import type { DialogButton, DialogShowResult } from "../src/pagelib/operations";
import type { MockClients } from "./clients";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import type { CallContext } from "./invoke";
import { MockWindowDialogs, WindowDialogEnded } from "./windowDialogs";
import type { World } from "./world";

/** The longest title, text and label, in characters, and the most buttons (dialog_show.go). */
const maxTitle = 80, maxText = 2000, maxLabel = 40, maxButtons = 3;

/** hidden (asks.go): a character that the user would not see. */
const hidden = /[\p{Cf}\u2028\u2029]|(?![\n\t])\p{Cc}/u;

const failed = (why: "unavailable" | "too-many", message: string) => new CommandError("unavailable", message, true, { why });

interface Waiting {
  plugin: string;
  /** Its windowdialog id while it is out. */
  id: string;
}

export class MockQuestions {
  private readonly line: Waiting[] = [];
  private readonly moved = new EventTarget();
  readonly dialogs: MockWindowDialogs<string | null>;
  private readonly buttons = new Map<string, readonly DialogButton[]>();

  constructor(private readonly clients: MockClients) {
    this.dialogs = new MockWindowDialogs<string | null>(clients);
  }

  /** Questions.ask: the id of the button pressed, or null when the user closed it. */
  async ask(world: World, plugin: string, params: Record<string, string>, buttons: readonly DialogButton[], signal?: AbortSignal): Promise<string | null> {
    if (this.line.some((w) => w.plugin === plugin)) throw failed("too-many", `${plugin} has a question open already: ask the next one once the user has answered it`);
    const mine: Waiting = { plugin, id: "" };
    this.line.push(mine);
    try {
      for (;;) {
        await this.turn(mine, signal);
        let window = "";
        try {
          return await this.dialogs.ask((id, w) => {
            mine.id = id;
            window = w;
            this.buttons.set(id, buttons);
            world.emit({ intent: { case: "showView", value: { name: "dialog.show", params: { ...params, id, window: w } } } });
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
    } finally {
      this.line.splice(this.line.indexOf(mine), 1);
      this.moved.dispatchEvent(new Event("moved"));
    }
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
    if (this.dialogs.of(id)?.window !== window) throw new ConnectError("no question of a plugin waits for that answer", Code.FailedPrecondition);
    if (answer === "done") {
      if (!buttons.some((b) => b.id === value)) throw new CommandError("invalid", `invalid --value: the question has no button "${value}"`);
      this.dialogs.answered(id, window, value);
    } else if (answer === "declined") {
      this.dialogs.answered(id, window, null);
    } else {
      throw new CommandError("invalid", "invalid --answer: a question is answered with done and its button's id, or declined");
    }
    return true;
  }
}

/** questionArgs: the title, text and buttons, each checked as the user is to read it. */
function questionArgs(a: Record<string, string | undefined>): { params: Record<string, string>; buttons: DialogButton[] } {
  const title = (a.title ?? "").trim(), text = (a.text ?? "").trim();
  const invalid = (arg: string, why: string) => new CommandError("invalid", `invalid --${arg}: ${why}`);
  const shown = (arg: string, v: string) => {
    const c = hidden.exec(v)?.[0];
    if (c) throw invalid(arg, `it has a character that the user would not see (U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? ""}): write it so that they can read all of it`);
  };
  if (!title) throw invalid("title", "a question has a title");
  if (/[\n\r]/.test(title)) throw invalid("title", "a title is one line: the text says the rest");
  if (Array.from(title).length > maxTitle) throw invalid("title", `a title has at most ${String(maxTitle)} characters: the text says the rest`);
  if (Array.from(text).length > maxText) throw invalid("text", `a question's text has at most ${String(maxText)} characters`);
  shown("title", title);
  shown("text", text);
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
  return { params: { title, text, buttons: JSON.stringify(buttons) }, buttons };
}

/** dialog.show: a plugin's question, for its backend and its own pages. */
export function dialogShow(world: World): CommandEntry {
  return verb("dialog.show", {
    run: async (ctx, a) => {
      const call = ctx as CallContext;
      if (call.origin !== CallOrigin.PLUGIN) {
        throw failed("unavailable", "dialog.show is a plugin's question: its backend and its own pages ask it. A thread asks the user in its conversation");
      }
      const { params, buttons } = questionArgs(a);
      const button = await world.questions.ask(world, call.dialogCaller?.name || "the plugin", params, buttons, call.signal);
      const result: DialogShowResult = button === null ? { closed: true } : { button };
      return { message: button === null ? "the user closed the question" : `the user pressed ${button}`, resultJson: JSON.stringify(result) };
    },
  });
}

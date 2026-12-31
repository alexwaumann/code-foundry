/**
 * A plugin's pick, picker.show (internal/command/picker_show.go): a title and the rows it offers,
 * which the window shows in its palette as Go to Thread shows threads. The answer is the id of the
 * row the user picked, or that they closed the palette. It answers the user, so it never waits:
 * with no window, or the palette or a dialog open, it is refused at once. A page shows it after the
 * user's click, and hello's greet-pick (pluginStore.ts) as a backend does, from a command the user ran.
 */
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import type { PickerItem, PickerShowResult } from "../src/pagelib/operations";
import { waitDialog, type MockAppDialog } from "./appDialogs";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import type { CallContext } from "./invoke";
import type { World } from "./world";

/** The longest title and placeholder, and row id, name, detail, group and reason, and the most rows (picker_show.go). */
const maxTitle = 80, maxID = 128, maxName = 120, maxDetail = 120, maxGroup = 60, maxReason = 80, maxItems = 500;

/** hidden (asks.go): a character that the user would not see. */
const hidden = /[\p{Cf}\u2028\u2029]|(?![\n\t])\p{Cc}/u;

const fields = new Set(["id", "name", "icon", "detail", "group", "disabled"]);

const invalid = (arg: string, why: string) => new CommandError("invalid", `invalid --${arg}: ${why}`);
const failed = (why: "unavailable" | "gesture", message: string) => new CommandError("unavailable", message, true, { why });

function shown(arg: string, v: string): void {
  const c = hidden.exec(v)?.[0];
  if (c) throw invalid(arg, `it has a character that the user would not see (U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? ""}): write it so that they can read all of it`);
}

/** line: one line that the user reads, what the message calls it. */
function line(arg: string, what: string, v: string, max: number, required: boolean): void {
  if (v === "" && required) throw invalid(arg, `${what} is needed`);
  if (/[\n\r]/.test(v)) throw invalid(arg, `${what} is one line`);
  if (Array.from(v).length > max) throw invalid(arg, `${what} has at most ${String(max)} characters`);
  shown(arg, v);
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** pickerArgs: the title, placeholder and rows of a pick, each checked as the user is to read it. */
function pickerArgs(a: Record<string, string | undefined>): { params: Record<string, string>; items: PickerItem[] } {
  const title = (a.title ?? "").trim(), placeholder = (a.placeholder ?? "").trim();
  line("title", "a pick's title", title, maxTitle, true);
  line("placeholder", "the placeholder", placeholder, maxTitle, false);
  let raw: unknown;
  try {
    raw = JSON.parse(a.items ?? "");
  } catch (err) {
    throw invalid("items", `a JSON list of {id, name, icon, detail, group, disabled}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(raw)) throw invalid("items", "a JSON list of {id, name, icon, detail, group, disabled}");
  if (raw.length === 0) throw invalid("items", "a pick has at least one row");
  if (raw.length > maxItems) throw invalid("items", `a pick has at most ${String(maxItems)} rows, and this one has ${String(raw.length)}: offer fewer, the ones the user is likeliest to want`);
  const seen = new Set<string>();
  const items = (raw as unknown[]).map((r, i) => {
    const o = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
    const unknown = Object.keys(o).find((k) => !fields.has(k));
    if (unknown) throw invalid("items", `a JSON list of {id, name, icon, detail, group, disabled}: json: unknown field "${unknown}"`);
    const it = { id: text(o.id), name: text(o.name).trim(), icon: text(o.icon), detail: text(o.detail).trim(), group: text(o.group).trim(), disabled: text(o.disabled).trim() };
    if (it.id === "" || Array.from(it.id).length > maxID) throw invalid("items", `row ${String(i + 1)}'s id has 1 to ${String(maxID)} characters`);
    if (seen.has(it.id)) throw invalid("items", `two rows have the id "${it.id}"`);
    if (it.icon !== "" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(it.icon)) throw invalid("items", `row "${it.id}"'s icon is a lucide icon's kebab name, such as git-branch`);
    try {
      shown("items", it.id);
      line("items", "its name", it.name, maxName, true);
      line("items", "its detail", it.detail, maxDetail, false);
      line("items", "its group", it.group, maxGroup, false);
      line("items", "why it is disabled", it.disabled, maxReason, false);
    } catch (err) {
      if (err instanceof CommandError) throw new CommandError(err.kind, `row "${it.id}": ${err.message.replace(/^invalid --items: /, "")}`);
      throw err;
    }
    seen.add(it.id);
    const item: PickerItem = { id: it.id, name: it.name, ...(it.icon && { icon: it.icon }), ...(it.detail && { detail: it.detail }), ...(it.group && { group: it.group }), ...(it.disabled && { disabled: it.disabled }) };
    return item;
  });
  return { params: { title, placeholder, items: JSON.stringify(items) }, items };
}

const result = (message: string, r: PickerShowResult) => ({ message, resultJson: JSON.stringify(r) });

/** picker.show: a plugin's pick, for its own pages (and, in the daemon, its backend). */
export function pickerShow(world: World): CommandEntry {
  return verb("picker.show", {
    run: async (ctx, a) => {
      const call = ctx as CallContext;
      if (call.origin !== CallOrigin.PLUGIN) {
        throw failed("unavailable", "picker.show is a plugin's pick: its backend and its own pages show it. A thread asks the user in its conversation");
      }
      if (!call.afterClick && !call.dialogCaller?.forUser) {
        throw failed("gesture", "picker.show opens the palette, which a page does only from the user's click or key press: start it in the handler, before slow awaits");
      }
      const { params, items } = pickerArgs(a);
      const name = call.dialogCaller?.name || "the plugin";
      const d: MockAppDialog = {
        view: "picker.show",
        name: `${name}'s pick "${params.title ?? ""}"`,
        shows: "",
        pick: true,
        resolve: (_w, value) => {
          const it = items.find((i) => i.id === value);
          if (!it) throw new CommandError("invalid", `the pick has no row "${value}"`);
          if (it.disabled) throw new CommandError("invalid", `row "${value}" cannot be picked now: ${it.disabled}`);
          return Promise.resolve(result(`the user picked ${it.name}`, { item: it.id }));
        },
      };
      try {
        return await waitDialog(world, "picker.show", d, call, { ...params, caller: name });
      } catch (err) {
        if (err instanceof CommandError && (err.detail as { why?: string } | undefined)?.why === "declined") return result("the user closed the pick", { closed: true });
        throw err;
      }
    },
  });
}

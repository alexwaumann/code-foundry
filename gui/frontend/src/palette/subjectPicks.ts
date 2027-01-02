/**
 * The palette's "Title…" rows: a command whose arg names what it acts on (ArgSpec.pick) is offered
 * where nothing in front names one, as "Rename Project…". Its first step picks one from the
 * window's own rows (palette/picks), dimmed with the command's reason where it cannot take one
 * (CommandService.Available, asked when the pick opens); then the command goes on as it does from
 * that one's page: its prompts, its dialog or its question. Where something in front names one,
 * the command's own row acts on it, and the "…" row is there for a query only, so that the empty
 * list does not fill up with twins. A kind with nothing to pick offers no row. What is picked can
 * change before the command runs: the command decides again then, and refuses as it does anywhere.
 */
import { callOf, commandAvailability, type ArgSpecView, type CommandView, type UiContextView } from "@/api/command";
import { presentInPalette, invokeStarted } from "@/keys/bindings";
import type { PickerRow } from "@/lib/pickerItems";
import { pickRows, setPickRows } from "@/stores/gotoPick";
import { useUiStore } from "@/stores/ui";
import { promptedArgs } from "./args";
import { pickKind, type PickKind } from "./picks";

/** The command's own call's picked arg and its kind, or null when it has none this window can pick. */
function pickedArg(c: CommandView): { arg: ArgSpecView; kind: PickKind } | null {
  if (c.call !== undefined || c.picks) return null;
  for (const arg of c.args) {
    const kind = arg.pick ? pickKind(arg.pick) : undefined;
    if (kind) return { arg, kind };
  }
  return null;
}

/**
 * Whether the palette leaves the command's own row out in `ctx`: its subject is picked, and nothing
 * in front names one, so that the row could only ask for it as typed text or fail.
 */
export function awaitsPick(c: CommandView, ctx: UiContextView): boolean {
  const p = pickedArg(c);
  return p !== null && !p.kind.inFront(ctx);
}

/**
 * The "…" rows of `commands` in `ctx`: of those the palette lists, with something to pick. With
 * `searching`, the query's list, also those whose subject something in front names.
 */
export function subjectRows(commands: readonly CommandView[], ctx: UiContextView, searching: boolean): CommandView[] {
  return commands.flatMap((c) => {
    const p = pickedArg(c);
    if (!p || c.noPalette || (!searching && p.kind.inFront(ctx)) || p.kind.rows().length === 0) return [];
    return [{ ...c, call: `${c.name} …`, title: `${c.title}…`, keybindings: [], available: true, picks: { arg: p.arg.name, title: c.title } }];
  });
}

/** The first letter of a reason in capitals: a dimmed row says it on its own. */
function sentence(reason: string): string {
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}

/** Picked in the palette: the pick of what `row` (a "…" row) acts on, then the command on the one picked. */
export function startSubjectPick(row: CommandView): void {
  if (!row.picks) return;
  const { arg: argName, title } = row.picks;
  const command: CommandView = { ...row, title, keybindings: [] };
  delete command.call;
  delete command.picks;
  const spec = command.args.find((a) => a.name === argName);
  const kind = spec?.pick ? pickKind(spec.pick) : undefined;
  if (!kind) return;
  const rows = kind.rows();
  const p = pickRows({
    purpose: title,
    placeholder: kind.placeholder,
    rows,
    onPick: (id) => {
      runOn(command, argName, id, kind.context(id));
    },
  });
  // Nothing is dimmed until the daemon has said, and a failed read dims nothing: the command decides when it runs.
  commandAvailability(command.name, rows.map((r) => kind.context(r.id))).then(
    (got) => {
      setPickRows(
        p,
        rows.map((r, i): PickerRow => (got[i]?.available === false ? { ...r, disabled: sentence(got[i].reason) || "Not available" } : r)),
      );
    },
    () => {},
  );
}

/**
 * `command` run on the one picked, as its page runs it: its dialog (Publish, the action editor),
 * its prompts in the palette with that one in the context (Rename's name), or the call, which asks
 * its question if it has one.
 */
function runOn(command: CommandView, arg: string, id: string, ctx: UiContextView): void {
  const args = { [arg]: id };
  if (presentInPalette(callOf(command), args)) return;
  if (promptedArgs(command).length > 0) useUiStore.getState().openPalette("", command.name, ctx);
  else invokeStarted(command.name, args, ctx);
}

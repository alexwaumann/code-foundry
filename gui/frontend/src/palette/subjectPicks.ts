/**
 * The palette's "Title…" rows: a command whose arg names what it acts on (ArgSpec.pick) is offered
 * where nothing in front names one, as "Rename Project…". Its first step picks one from the
 * window's own rows (palette/picks), dimmed with the command's reason where it cannot take one
 * (CommandService.Available, asked when the pick opens); then the command goes on as it does from
 * that one's page: its prompts, its dialog or its question. A value (Undo…'s change) has no page:
 * nothing is dimmed, and the command runs on the one picked where the palette is. Where something
 * in front names one, the command's own row acts on it, and the "…" row is there for a query only,
 * so that the empty list does not fill up with twins. A kind with nothing to pick offers no row.
 * What is picked can change before the command runs: the command decides again then, and refuses
 * as it does anywhere.
 */
import { callOf, commandAvailability, type ArgSpecView, type CommandView, type UiContextView } from "@/api/command";
import { presentInPalette, invokeStarted } from "@/keys/bindings";
import type { PickerRow } from "@/lib/pickerItems";
import { pickRows, setPickRows } from "@/stores/gotoPick";
import { useUiStore } from "@/stores/ui";
import { promptedArgs } from "./args";
import { pickKind, type PickKind, type SubjectPage, type SubjectPickOpen } from "./picks";
import { windowReason } from "./picks/windowReasons";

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
    return [{ ...c, call: `${c.name} …`, title: withEllipsis(c.title), keybindings: [], available: true, picks: { arg: p.arg.name, title: c.title } }];
  });
}

/** A title that asks for more: "Rename Project…"; one that says so already (thread.move's) keeps its own. */
function withEllipsis(title: string): string {
  return title.endsWith("…") ? title : `${title}…`;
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
  const { context } = kind;
  if (!context) {
    // A value: the command takes the one picked here, where the palette is, and no page of it is asked about.
    (kind.open ?? openRows)({
      purpose: title,
      placeholder: kind.placeholder,
      rows,
      onPick: (id) => {
        invokeStarted(command.name, { ...command.given, [argName]: id });
      },
    });
    return;
  }
  // What the window itself knows it cannot go on with (Move Thread… for a thread with nowhere else to run) is dimmed at once.
  const own = Object.fromEntries(
    rows.flatMap((r) => {
      const why = windowReason(command.name, context(r.id));
      return why ? [[r.id, why]] : [];
    }),
  );
  const page = (kind.open ?? openRows)({
    purpose: title,
    placeholder: kind.placeholder,
    rows,
    onPick: (id) => {
      runOn(command, argName, id, context(id));
    },
  });
  if (Object.keys(own).length > 0) page.dim(own);
  // The daemon's reasons join when it has said; a failed read dims nothing more: the command decides when it runs.
  commandAvailability(command.name, rows.map((r) => context(r.id))).then(
    (got) => {
      const daemon = Object.fromEntries(rows.flatMap((r, i) => (got[i]?.available === false ? [[r.id, sentence(got[i].reason) || "Not available"]] : [])));
      page.dim({ ...own, ...daemon });
    },
    () => {},
  );
}

/** The pick of a kind's rows on the palette's pick page (a plugin's pick's), with dimmed rows that cannot be picked. */
function openRows(o: SubjectPickOpen): SubjectPage {
  const p = pickRows(o);
  return {
    dim: (reasons) => {
      setPickRows(
        p,
        o.rows.map((r): PickerRow => (reasons[r.id] ? { ...r, disabled: reasons[r.id] ?? "" } : r)),
      );
    },
  };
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

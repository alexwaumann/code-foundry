import { useLayoutStore } from "@/stores/layout";
import { userThemes } from "@/themes";

/** One value of a live pick list: what is sent, what the row shows, and its trailing caption. */
export interface ArgChoice {
  value: string;
  label: string;
  hint?: string;
}

interface LiveArg {
  arg: string;
  choices: () => ArgChoice[];
  /** Whether the list's store has loaded; before that an empty list says nothing. */
  known?: () => boolean;
}

/** The spaces Switch Space can go to: every one but the current, in bar order; the hint is its ctrl+cmd+N place. */
function otherSpaces(): ArgChoice[] {
  const s = useLayoutStore.getState();
  const out: ArgChoice[] = [];
  s.spaceOrder.forEach((id, i) => {
    if (id === s.currentSpaceId) return;
    // The id is the value: two spaces may share a name.
    out.push({ value: id, label: s.spaces[id]?.name ?? id, hint: String(i + 1) });
  });
  return out;
}

/** The user's own themes Delete Theme can remove (files that did not load are the Themes page's to delete). */
function ownThemes(): ArgChoice[] {
  return userThemes().map((t) => ({ value: t.id, label: t.name, hint: t.scheme }));
}

/**
 * Optional args the palette asks for anyway, picked from a list the stores give when the
 * prompt opens: the daemon takes "one of" two args for these (space or --index, theme or
 * --file), so neither is required, and without a prompt the command ran bare and failed.
 */
const liveArgs: Readonly<Record<string, LiveArg>> = {
  "space.switch": { arg: "space", choices: otherSpaces, known: () => useLayoutStore.getState().loaded },
  "theme.delete": { arg: "theme", choices: ownThemes },
};

/** The arg of this command (its callOf) the palette asks for from a live list, if any. */
export function liveArgOf(command: string): string | undefined {
  return liveArgs[command]?.arg;
}

/** The live choices for this command's arg, or null when it has none (use argChoices). */
export function liveChoices(command: string, arg: string): ArgChoice[] | null {
  const live = liveArgs[command];
  return live?.arg === arg ? live.choices() : null;
}

/** False only for a command with a live arg whose (loaded) list is empty: there is nothing to pick. */
export function hasLiveChoices(command: string): boolean {
  const live = liveArgs[command];
  if (!live || live.known?.() === false) return true;
  return live.choices().length > 0;
}

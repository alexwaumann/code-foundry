import type { UiContextView } from "@/api/command";
import { tildify } from "@/lib/path";
import { useActionsStore } from "@/stores/actions";
import { useLayoutStore } from "@/stores/layout";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import { userThemes } from "@/themes";

/** One value of a live pick list: what is sent, what the row shows, and its trailing caption. */
export interface ArgChoice {
  value: string;
  label: string;
  hint?: string;
}

interface LiveArg {
  arg: string;
  /** The values for the command run in `ctx`: the prompt's context, what is in front or the one picked. */
  choices: (ctx: UiContextView) => ArgChoice[];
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

/** A project as a value: its id, its name, and its folder as the hint. */
function projectChoice(id: string): ArgChoice {
  const p = useProjectsStore.getState().byId[id];
  return { value: id, label: p?.name || id, hint: p ? tildify(p.path) : "" };
}

/** The projects thread `threadId` could add: every project not one of its own, in the projects' order. */
export function projectsToAdd(threadId: string): ArgChoice[] {
  const own = useThreadsStore.getState().byId[threadId]?.projectIds ?? [];
  return useProjectsStore.getState().order.filter((id) => !own.includes(id)).map(projectChoice);
}

/** The projects thread `threadId` could take out: its own but the one it runs in (its primary), which stays. */
export function projectsToTakeOut(threadId: string): ArgChoice[] {
  const t = useThreadsStore.getState().byId[threadId];
  return (t?.projectIds ?? []).filter((id) => id !== t?.projectId).map(projectChoice);
}

/** The actions a command run in `ctx` can name: those of the thread's projects, else of the project in front. */
export function actionsIn(ctx: UiContextView): ArgChoice[] {
  const t = useThreadsStore.getState().byId[ctx.activeThreadId];
  const projects = t ? t.projectIds : ctx.activeProjectId ? [ctx.activeProjectId] : [];
  const { byId, byProject } = useActionsStore.getState();
  const several = projects.length > 1;
  return projects.flatMap((p) =>
    (byProject[p] ?? []).flatMap((id) => {
      const a = byId[id];
      if (!a) return [];
      // The id is the value: two projects may each have an action of that name.
      return [{ value: id, label: a.name, hint: several ? (useProjectsStore.getState().byId[p]?.name ?? "") : a.command }];
    }),
  );
}

/**
 * Args the palette asks for from a list the stores give when the prompt opens. Optional ones
 * that it asks for anyway: the daemon takes "one of" two args for these (space or --index, theme
 * or --file), so neither is required, and without a prompt the command ran bare and failed.
 * Required ones that name what the user knows by name, not by id: the project a thread gains or
 * loses, the action that runs or is edited.
 */
const liveArgs: Readonly<Record<string, LiveArg>> = {
  "space.focus": { arg: "space", choices: otherSpaces, known: () => useLayoutStore.getState().loaded },
  "theme.delete": { arg: "theme", choices: ownThemes },
  "thread.project.add": { arg: "project", choices: (ctx) => projectsToAdd(ctx.activeThreadId) },
  "thread.project.remove": { arg: "project", choices: (ctx) => projectsToTakeOut(ctx.activeThreadId) },
  "action.run": { arg: "action", choices: actionsIn },
  "action.edit": { arg: "action", choices: actionsIn },
};

/** The arg of this command (its callOf) the palette asks for from a live list, if any. */
export function liveArgOf(command: string): string | undefined {
  return liveArgs[command]?.arg;
}

/** The live choices for this command's arg run in `ctx`, or null when it has none (use argChoices). */
export function liveChoices(command: string, arg: string, ctx: UiContextView): ArgChoice[] | null {
  const live = liveArgs[command];
  return live?.arg === arg ? live.choices(ctx) : null;
}

/** False only for a command with a live arg whose (loaded) list in `ctx` is empty: there is nothing to pick. */
export function hasLiveChoices(command: string, ctx: UiContextView): boolean {
  const live = liveArgs[command];
  if (!live || live.known?.() === false) return true;
  return live.choices(ctx).length > 0;
}

/**
 * String args that a call takes a folder for, which the palette asks for as a path: plugin.install
 * takes a registry's name too, and the row that enables a folder (the Plugins page's "Add a dev
 * plugin") asks for one.
 */
const pathArgs: Readonly<Record<string, { arg: string; placeholder: string }>> = {
  "plugin.install --enable": { arg: "ref", placeholder: "The plugin's folder" },
};

/** What the palette shows in an empty field when it asks for this command's (its callOf) arg as a path, though its type is a string; undefined when it does not. */
export function pathPlaceholder(command: string, arg: string): string | undefined {
  const p = pathArgs[command];
  return p?.arg === arg ? p.placeholder : undefined;
}

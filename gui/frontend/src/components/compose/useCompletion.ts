import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { SkillSourceView, SkillView } from "@/api/filesystem";
import type { SlashCommandView } from "@/api/slashCommands";
import {
  commandItems,
  dismissCard,
  fileItems,
  groupSkills,
  nextCard,
  skillSourcesKey,
  type CardMemo,
  type CardShow,
  type CompletionGroup,
  type CompletionItem,
  type TriggerChar,
} from "@/lib/completion";
import { cancelFiles, requestFiles, useFilesEntry } from "@/stores/files";
import { useBuiltinCommands } from "@/stores/builtinCommands";
import { useSkills, useSkillsLoading } from "@/stores/skills";
import type { CompletionKey, EditorTrigger, PromptEditorHandle } from "./PromptEditor";

export type { CompletionGroup, CompletionItem } from "@/lib/completion";

const NO_SKILLS: readonly SkillView[] = [];
const NO_MEMBERS: readonly string[] = [];

/** A completion source: the rows for a trigger's query, and whether it has anything at all. */
export interface CompletionSource {
  char: TriggerChar;
  /** The listbox's accessible name: "Skills", "Files". */
  label: string;
  /** False while nothing is loaded, or with nothing to offer: no card. */
  available: boolean;
  groups: CompletionGroup[];
  /**
   * The query `groups` answer: the trigger's for a source that answers at once, an earlier
   * one while an asynchronous source is still looking (null: nothing answered yet).
   */
  query: string | null;
  /** The answer for the trigger's query is taking long: the card says "Searching…". */
  searching: boolean;
  /**
   * `groups` are a list read for other sources than the composer's now (a project was added
   * to the draft or taken out, and its list is being read): shown, but Enter and Tab wait.
   */
  settling?: boolean;
  /** "No skills match". */
  emptyText: string;
  /**
   * Nothing matching shows no card instead of `emptyText` (the `#` card: a number that is
   * not a pull request stays text, and Enter sends).
   */
  quietEmpty?: boolean;
  /**
   * When set, Enter picks a row only on intent: after the arrow keys moved the highlight,
   * or for a row this accepts for the query (the `#` card: the typed number is that pull
   * request's). Otherwise Enter closes the card and does what it does without one (sends),
   * so "fixes #18" + Enter sends as typed while #187 is listed. Tab and a click always pick.
   */
  enterPicks?: (item: CompletionItem, query: string) => boolean;
}

/**
 * What "/" offers before Claude reported a list (the new-thread composer, a thread Claude
 * never ran in): the skills of the disk scan (stores/skills.ts, loaded by the composer for
 * `sourcesKey`), grouped by project in member order with headings when the draft has more
 * than one project, then the user's under "User"; then, as plain text (lib/completion
 * commandItems), the app's and the plugins' under "Skills", where a running thread has them
 * too, and Claude Code's own commands (stores/builtinCommands.ts, loaded by the composer)
 * under "Claude Code". A skill named like one of those is left out: "/name"
 * runs Claude's. Until the scan's first answer nothing is answered (a pick of the built-ins
 * alone could be a different one once the project's skills come: "/review" is /code-review's
 * alias), so the card waits as for a file search; a failed scan goes on without it.
 */
export function useSkillSource(trigger: EditorTrigger | null, sourcesKey: string, members: readonly string[]): CompletionSource {
  const { skills: scanned, loading, settling } = useScan(sourcesKey);
  const builtins = useBuiltinCommands();
  const query = trigger?.char === "/" && loading === null ? trigger.query : null;
  const skills = useMemo(() => {
    if (builtins.length === 0) return scanned;
    const own = new Set(builtins.map((c) => c.name));
    return scanned.filter((s) => !own.has(s.name));
  }, [scanned, builtins]);
  const groups = useMemo<CompletionGroup[]>(() => {
    if (query === null) return [];
    const multi = members.length > 1;
    const fromScan = groupSkills(skills, query, members).map<CompletionGroup>((g) => ({
      key: g.projectId || "~",
      heading: g.projectId === "" ? { kind: "user" } : multi ? { kind: "project", projectId: g.projectId } : null,
      items: g.skills.map((s) => ({
        key: `${g.projectId}/${s.name}`,
        label: `/${s.name}`,
        detail: s.description,
        tag: { tagKind: "skill", name: s.name, projectId: g.projectId },
      })),
    }));
    const app = skills.filter((s) => s.scope === "app").map((s) => ({ name: s.name, description: s.description, argumentHint: "", aliases: [], builtin: false }));
    return [...fromScan, ...commandItems([...app, ...builtins], NO_SKILLS, query, NO_MEMBERS)];
  }, [skills, builtins, query, members]);
  const commands = builtins.length > 0;
  return {
    char: "/",
    label: commands ? "Slash commands" : "Skills",
    available: loading !== null || skills.length > 0 || commands,
    groups,
    query,
    searching: trigger?.char === "/" && loading === "slow",
    settling,
    emptyText: commands ? "No commands match" : "No skills match",
  };
}

/**
 * The disk scan of `sourcesKey` as a composer offers it, and whether it has not answered
 * yet. While the list of new sources is read (a project added to the draft or taken out), the
 * list the composer had stays, settling: groupSkills keeps the rows of the projects still in
 * the draft, and Enter and Tab wait for the new list, whose rows may rank another first. A
 * composer that never had a list waits with the card closed.
 */
function useScan(sourcesKey: string): { skills: readonly SkillView[]; loading: "loading" | "slow" | null; settling: boolean } {
  const scanned = useSkills(sourcesKey);
  const loading = useSkillsLoading(sourcesKey);
  const [kept, setKept] = useState(scanned);
  // The last answered list, derived during render.
  if (loading === null && kept !== scanned) setKept(scanned);
  const settling = loading !== null && kept.length > 0;
  return settling ? { skills: kept, loading: null, settling } : { skills: scanned, loading, settling };
}

/**
 * A running thread's slash commands after "/" (stores/thread.ts useSlashCommands, what
 * "/name" will run), grouped by lib/completion commandItems: the skills the disk scan
 * (`sourcesKey`, loaded by the composer) knows keep their project and "User" groups and
 * their tags, other skills go under "Skills", Claude Code's own under "Claude Code" as
 * plain text. The composer uses it while the list is not empty, useSkillSource otherwise.
 * It waits for the scan's first answer as useSkillSource does: the scan moves a skill into its
 * project's group, and makes its row a tag.
 */
function useCommandSource(trigger: EditorTrigger | null, commands: readonly SlashCommandView[], sourcesKey: string, members: readonly string[]): CompletionSource {
  const { skills, loading, settling } = useScan(sourcesKey);
  const query = trigger?.char === "/" && loading === null ? trigger.query : null;
  const groups = useMemo<CompletionGroup[]>(() => (query === null ? [] : commandItems(commands, skills, query, members)), [commands, skills, query, members]);
  return {
    char: "/",
    label: "Slash commands",
    available: commands.length > 0,
    groups,
    query,
    searching: trigger?.char === "/" && loading === "slow",
    settling,
    emptyText: "No commands match",
  };
}

/**
 * A thread composer's "/": Claude's own list for the thread (what "/name" runs), and
 * while there is none (Claude never ran in it) the disk scan with Claude Code's own
 * commands (useSkillSource).
 */
export function useSlashSource(trigger: EditorTrigger | null, commands: readonly SlashCommandView[], sourcesKey: string, members: readonly string[]): CompletionSource {
  const skillSource = useSkillSource(trigger, sourcesKey, members);
  const commandSource = useCommandSource(trigger, commands, sourcesKey, members);
  return commands.length > 0 ? commandSource : skillSource;
}

/**
 * Files after "@" (stores/files.ts): asks for the trigger's query whenever it changes
 * (debounced there; nothing while the card is only navigated), and offers the latest
 * answer grouped by project, the primary first, with headings when the draft has more than
 * one project.
 */
export function useFileSource(trigger: EditorTrigger | null, sources: readonly SkillSourceView[], members: readonly string[], primary: string): CompletionSource {
  const entry = useFilesEntry(skillSourcesKey(sources));
  const query = trigger?.char === "@" ? trigger.query : null;
  useEffect(() => {
    if (query === null) return;
    requestFiles(sources, query);
    return () => {
      cancelFiles(sources);
    };
  }, [sources, query]);
  const answered = entry?.answered ?? null;
  const results = entry?.results;
  const groups = useMemo<CompletionGroup[]>(
    () => (query === null || answered === null || !results ? [] : fileItems(results, answered, members, primary)),
    [query, answered, results, members, primary],
  );
  return {
    char: "@",
    label: "Files",
    available: true,
    groups,
    query: query === null ? null : answered,
    searching: query !== null && answered !== query && entry?.searching === true,
    emptyText: "No files match",
  };
}

/** What the card shows: CardShow, or "searching" while a slow answer is awaited. */
type CompletionShow = CardShow | "searching";

/** What the composer renders and wires: the card's model and the editor's hooks into it. */
export interface Completion {
  show: CompletionShow;
  label: string;
  groups: CompletionGroup[];
  emptyText: string;
  /** Index into the flattened rows. */
  selected: number;
  /**
   * The row Enter inserts on the open card, for its key hints: `selected`, or for an
   * `enterPicks` source with no arrow-key intent the row the query names. Null: Enter
   * closes the card and sends (or the card is closed).
   */
  enterRow: number | null;
  listId: string;
  optionId: (index: number) => string;
  /** For the editor's aria-controls / aria-activedescendant while open. */
  aria: { controls: string; active: string } | null;
  onTrigger: (t: EditorTrigger | null) => void;
  onKey: (k: CompletionKey) => boolean;
  select: (index: number) => void;
  insert: (index: number) => void;
}

interface CardState {
  /** The inputs the state was derived from (trigger position, answered query, the rows' keys). */
  key: string;
  memo: CardMemo | null;
  show: CardShow;
  selected: number;
  /** The highlighted row's key: rows that change under the same query keep it highlighted. */
  row: string;
  /** The arrow keys moved the highlight (an `enterPicks` source's intent to pick). */
  moved: boolean;
}

const CLOSED: CardState = { key: "", memo: null, show: "none", selected: 0, row: "", moved: false };

/**
 * The highlight on new rows: the row it was on while the query is the one answered before (a
 * late list, an answer that ranks again), with its arrow-key intent; else, or once that row is
 * gone, the first.
 */
function keptHighlight(prev: CardState, rows: readonly CompletionItem[], answered: { at: number; query: string }): Pick<CardState, "selected" | "row" | "moved"> {
  const same = prev.memo !== null && prev.memo.at === answered.at && prev.memo.query === answered.query && prev.row !== "";
  const i = same ? rows.findIndex((item) => item.key === prev.row) : -1;
  if (i < 0) return { selected: 0, row: rows[0]?.key ?? "", moved: false };
  return { selected: i, row: prev.row, moved: prev.moved };
}

/**
 * The row Enter inserts on an open card: the highlighted one, except that a source with
 * `enterPicks` and no arrow-key intent takes the first row it accepts for the query (null:
 * none, Enter closes the card and sends). The key and the card's hints both read it.
 */
function enterRowOf(rows: readonly CompletionItem[], c: Pick<CardState, "selected" | "moved">, query: string, picks: CompletionSource["enterPicks"]): number | null {
  if (!picks || c.moved) return c.selected;
  const i = rows.findIndex((item) => picks(item, query));
  return i < 0 ? null : i;
}

/**
 * The completion card of a prompt editor: which trigger is at the caret (reported by the
 * editor), what the source offers for it, when the card shows (lib/completion nextCard:
 * the no-match keystroke, Escape), the selected row, and inserting a row as a tag.
 * `trigger` and `setTrigger` are held by the caller, which also builds the source from
 * the trigger.
 *
 * An asynchronous source may answer an earlier query than the trigger's: while this
 * trigger has been answered before, the card goes on showing the latest answer, but Enter
 * and Tab pick nothing from it (the answer for what was typed may rank another row first) and
 * do nothing until it lands; a click picks the row it is on. So for a source that is
 * `settling`. A trigger nothing has answered yet waits with the card closed and Enter does
 * nothing (it would send the half-typed reference) until Escape dismisses the trigger. A slow
 * answer shows "Searching…", and Enter does nothing there either. Rows that
 * change under the same query keep the highlighted row highlighted. A source with
 * `enterPicks` (the `#` card) takes Enter only on intent.
 */
export function useCompletion(
  trigger: EditorTrigger | null,
  setTrigger: (t: EditorTrigger | null) => void,
  source: CompletionSource,
  editorRef: RefObject<PromptEditorHandle | null>,
): Completion {
  const listId = useId();
  const items = useMemo(() => source.groups.flatMap((g) => g.items), [source.groups]);
  const live = trigger !== null && trigger.char === source.char && source.available ? { at: trigger.from, query: trigger.query } : null;

  const [state, setState] = useState<CardState>(CLOSED);
  const answered =
    live && source.query !== null && (source.query === live.query || state.memo?.at === live.at) ? { at: live.at, query: source.query } : null;
  const rowKeys = useMemo(() => items.map((item) => item.key).join("\u0002"), [items]);
  const key = answered ? `${String(answered.at)}\u0001${answered.query}\u0001${rowKeys}` : live ? `${String(live.at)}\u0001wait` : "";
  let cur = state;
  if (state.key !== key) {
    // Derived from the trigger and the rows: recomputed during render when they change.
    const r = answered ? nextCard(state.memo, answered, items.length) : { show: "none" as const, memo: null };
    const highlight = answered ? keptHighlight(state, items, answered) : { selected: 0, row: "", moved: false };
    cur = { key, memo: r.memo, show: r.show, ...highlight };
    setState(cur);
  }
  const dismissed = live !== null && cur.memo?.at === live.at && cur.memo.dismissed;
  const show: CompletionShow = live && source.searching && !dismissed ? "searching" : source.quietEmpty && cur.show === "empty" ? "none" : cur.show;
  // Nothing has answered this trigger yet: Enter must not send what is about to be completed.
  const waiting = live !== null && answered === null && !dismissed;
  // The rows answer an earlier query than the one typed, or other sources: Enter and Tab wait for the answer.
  const settling = live !== null && answered !== null && source.settling === true && !dismissed;
  const stale = settling || (live !== null && answered !== null && answered.query !== live.query);

  // The editor calls onKey from its own handlers: it reads the latest render through this.
  const enterPicks = source.enterPicks;
  const latest = useRef({ show, waiting, stale, settling, cur, items, trigger, live, enterPicks });
  useLayoutEffect(() => {
    latest.current = { show, waiting, stale, settling, cur, items, trigger, live, enterPicks };
  });

  const insert = (index: number) => {
    const { items: rows, trigger: t } = latest.current;
    const item = rows[index];
    if (!item || !t) return;
    const range = { from: t.from, to: t.to };
    if (typeof item.tag === "string") editorRef.current?.insertText(range, item.tag);
    else editorRef.current?.insertTag(range, item.tag);
  };

  const select = (index: number) => {
    const row = latest.current.items[index]?.key ?? "";
    setState((s) => (s.selected === index ? s : { ...s, selected: index, row }));
  };

  const onKey = (k: CompletionKey): boolean => {
    const { show: sh, waiting: w, stale: old, settling: st, cur: c, items: rows, live: l, enterPicks: picks } = latest.current;
    // The answer for what was typed is still to come (none yet, "Searching…", or the rows are
    // other sources'): Enter waits. Closing the card here would make the next Enter send the
    // half-typed reference as text.
    if (k === "enter" && (w || sh === "searching" || st)) return true;
    // Escape before the first answer dismisses the trigger too (the card must not open
    // when the answer lands, and Enter sends again).
    if (!l || (sh === "none" && !(w && k === "escape"))) return false;
    if (k === "escape" || (sh !== "list" && k === "enter")) {
      setState((s) => ({ ...s, memo: dismissCard(l), show: "none" }));
      return true;
    }
    if (sh !== "list") return false;
    if (k === "up" || k === "down") {
      const n = rows.length;
      setState((s) => {
        const selected = (s.selected + (k === "down" ? 1 : n - 1)) % n;
        return { ...s, selected, row: rows[selected]?.key ?? "", moved: true };
      });
      return true;
    }
    // Enter or Tab: a pick from an earlier query's rows could be another than the typed query's answer gives.
    if (old) return true;
    if (k === "enter") {
      // An `enterPicks` source with no intent to pick and no row the query names: close and let Enter send.
      const i = enterRowOf(rows, c, l.query, picks);
      if (i === null) {
        setState((s) => ({ ...s, memo: dismissCard(l), show: "none" }));
        return false;
      }
      insert(i);
      return true;
    }
    insert(c.selected);
    return true;
  };

  const optionId = (index: number) => `${listId}-${String(index)}`;
  const open = show === "list";
  return {
    show,
    label: source.label,
    groups: source.groups,
    emptyText: show === "searching" ? "Searching…" : source.emptyText,
    selected: cur.selected,
    enterRow: open && live ? enterRowOf(items, cur, live.query, enterPicks) : null,
    listId,
    optionId,
    aria: open ? { controls: listId, active: optionId(cur.selected) } : null,
    onTrigger: setTrigger,
    onKey,
    select,
    insert,
  };
}

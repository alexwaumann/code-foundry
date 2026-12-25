import { useCallback, useEffect, useEffectEvent, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CodeViewDiffItem, CodeViewLineSelection, DiffHunksRenderer, FileDiffContentsLoader, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { CodeView, WorkerPoolContext, type CodeViewHandle, type CodeViewReactOptions } from "@pierre/diffs/react";
import { diffPool } from "@/components/code/diffs";
import { useKeptSelection } from "@/components/code/useKeptSelection";
import { useKeptSideways } from "@/components/code/useKeptSideways";
import type { DiffFile, DiffInsert, DiffProps } from "../Diff";
import { injected } from "../bridge";
import { DiffFileRow, Retry } from "./DiffFileRow";
import { DiffKeeper } from "./DiffKeeper";
import { DiffModels, isPlain, type DiffEntry } from "./diffModels";
import { DIFFS_KEY, savedDiff, withDiff, type DiffPlace } from "./diffPlace";
import { DiffFind, type FoundAt } from "./diffFind";
import { headLineOf, rangeOf, selectionOf } from "./diffRows";
import { noteOf, problemOf, ROW_HEIGHT, RowsContext, type Rows } from "./fileRow";
import { oldFromNew } from "./oldFromNew";
import { CUT_MS, patchFiles } from "./patchFiles";
import { movedLine } from "./place";
import { SLOT_SHADOW_CSS, SLOT_THEME } from "./slotTheme";
import { diffLinesOfSelection, onLineNumber } from "./textSelection";
import { atOnce, inTurns } from "./turns";
import { useFind } from "../useFind";
import "@/components/code/code.css";
import "./code.css";

const pool = diffPool();
// The pool draws nothing until it is ready; the fallback shows until then.
await pool.initialize();

/** The height of a row of code (code.css). */
const LINE_HEIGHT = 19;
/** How many files are read at once. The next ones may be out of view by the time these are drawn. */
const READS = 2;
const NO_FILES: readonly DiffFile[] = [];

const { view, sdk } = injected();

/** Another diff, or one of another target, is another reader with its own place, as in Code. */
export default function DiffBody(props: DiffProps) {
  const instance = useSyncExternalStore(sdk.observe, () => view.getSnapshot()?.instance);
  return <Reader key={[instance, props.name].join("\n")} instance={instance} {...props} />;
}

/** The files of a patch. While a long one is cut, those of the one before, or null. */
function usePatch(text: string | undefined): readonly DiffFile[] | null {
  const now = useMemo(() => {
    if (text === undefined) return null;
    const steps = patchFiles(text);
    return { steps, files: atOnce(steps, CUT_MS)?.value };
  }, [text]);
  const [last, setLast] = useState<readonly DiffFile[] | null>(null);
  if (now?.files && now.files !== last) setLast(now.files);
  useEffect(() => {
    if (!now || now.files) return;
    let wanted = true;
    void inTurns(now.steps, () => wanted).then((files) => { if (files) setLast(files); });
    return () => { wanted = false; };
  }, [now]);
  return now?.files ?? last;
}

/** Under a line, by the key that the library hands back. */
type Item = CodeViewDiffItem<string>;

const keyOf = ({ side, line, key = "" }: DiffInsert) => `${side}:${String(line)}:${key}`;
const annotationsOf = (inserts: readonly DiffInsert[]): NonNullable<Item["annotations"]> =>
  inserts.map((insert) => ({ side: insert.side === "base" ? "deletions" : "additions", lineNumber: insert.line, metadata: keyOf(insert) }));

/** The library's items. It looks at one again only when its version is another, so one that is the same stays the same object. */
class Items {
  #last = new Map<string, Item>();

  of(entries: readonly DiffEntry[], folded: (entry: DiffEntry) => boolean, inserts: readonly DiffInsert[]): Item[] {
    const items = entries.map((entry): Item => {
      const { id, drawn, current } = entry;
      const last = this.#last.get(id);
      const fileDiff = drawn?.diff ?? entry.empty;
      // Those of a file that is still shown as it was stay at the lines they were given for.
      const annotations = last && drawn && !current ? (last.annotations ?? []) : annotationsOf(inserts.filter(({ path }) => path === entry.file.path));
      const collapsed = folded(entry);
      if (last?.fileDiff === fileDiff && last.collapsed === collapsed && String(last.annotations?.map((a) => a.metadata)) === String(annotations.map((a) => a.metadata))) return last;
      return { id, type: "diff", fileDiff, annotations, collapsed, version: (last?.version ?? 0) + 1 };
    });
    this.#last = new Map(items.map((item) => [item.id, item]));
    return items;
  }
}

interface Picked extends CodeViewLineSelection {
  /** The contents that the lines count in. */
  of: DiffFile;
  /** Selected as text, which shows by itself. */
  text: boolean;
}

/** A file that the library has drawn. */
interface OnScreen {
  fileDiff: FileDiffMetadata;
  renderer: DiffHunksRenderer;
  box: HTMLElement;
}

/** Not in its types. */
const isColoured = (renderer: DiffHunksRenderer) => (renderer as unknown as { renderCache?: { highlighted: boolean } }).renderCache?.highlighted === true;

/** Lines that were selected in a file, in the file as it is now; null when that cannot be told. */
function moved(picked: Picked, of: DiffFile): Picked | null {
  const { range } = picked;
  const now = (line: number, side: SelectedLineRange["side"]) => {
    const [a, b] = side === "deletions" ? [picked.of.base, of.base] : [picked.of.head, of.head];
    return typeof a === "string" && typeof b === "string" ? movedLine(a, b, line) : null;
  };
  const start = now(range.start, range.side);
  const end = now(range.end, range.endSide ?? range.side);
  if (start === null || end === null) return null;
  // The text itself is no longer selected once its rows are others.
  return { ...picked, of, range: { ...range, start, end }, text: picked.text && start === range.start && end === range.end };
}

function Reader({ instance, name, files, patch, split = false, wrap = false, whole = false, header = true, actions, folded, onFold, marked = null, reveal, onSelect, onTop, inserts, className }: DiffProps & { instance: string | undefined }) {
  const [saved] = useState(() => savedDiff(sdk.valuesOf(instance)?.draft, name));
  const cut = usePatch(patch);
  const list = files ?? cut ?? NO_FILES;
  const [models] = useState(() => new DiffModels());
  useMemo(() => models.update(list), [models, list]);
  const entries = useSyncExternalStore(models.subscribe, models.get);
  useEffect(() => { void models.read(); }, [models, list]);

  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);

  const [folds, setFolds] = useState(saved.folded ?? {});
  const several = entries.length > 1;
  const isFolded = useCallback((entry: DiffEntry) => header && (folded?.[entry.file.path] ?? folds[entry.id] ?? (several && entry.long === true)), [header, folded, folds, several]);
  // Nothing to draw is drawn as folded: its row says what there is.
  const closed = useCallback((entry: DiffEntry) => !entry.drawn || entry.drawn.rows === 0 || !!entry.file.binary || isFolded(entry), [isFolded]);
  const [make] = useState(() => new Items());
  const items = useMemo(() => make.of(entries, closed, inserts ?? []), [make, entries, closed, inserts]);

  // The last `reveal` that was followed.
  const [followed, setFollowed] = useState(saved.reveal);
  if (marked !== null && reveal !== undefined && reveal !== followed) {
    setFollowed(reveal);
    if ("start" in marked) setFolds((now) => ({ ...now, [marked.path]: false }));
  }

  const handle = useRef<CodeViewHandle<string, undefined>>(null);
  const root = useRef<HTMLDivElement>(null);
  const keep = useEffectEvent((place: DiffPlace) => {
    const draft = withDiff(sdk.valuesOf(instance)?.draft, name, { place, folded: folds, ...(followed !== undefined && { reveal: followed }) });
    sdk.put("draft", DIFFS_KEY, draft[DIFFS_KEY], instance);
    const at = byId.get(place.path);
    const path = at?.file.path ?? place.path;
    // The library names a line that is on both sides by its old number.
    const now = place.side === "base" && at?.drawn ? headLineOf(at.drawn.diff, place.line) : null;
    onTop?.(now ? { path, side: "head", line: now } : place.line ? { path, side: place.side, line: place.line } : { path });
  });
  const [keeper] = useState(() => new DiffKeeper());
  useLayoutEffect(() => { keeper.onPlace((place) => { keep(place); }); }, [keeper]);

  // Files on screen, by id.
  const drawn = useRef(new Map<string, OnScreen>());
  const settle = useRef<(() => void) | null>(null);
  // Before the library hears of the items, in the layout effects of its own component. It would
  // keep a file that changed on screen as it was until the new one is highlighted.
  useInsertionEffect(() => {
    settle.current = keeper.next(entries);
    for (const { id, fileDiff } of items) {
      const before = drawn.current.get(id);
      if (!before || before.fileDiff === fileDiff) continue;
      pool.carryColours(before.fileDiff, fileDiff);
      before.renderer.clearRenderCache();
    }
  }, [keeper, entries, items]);
  // One file without a row of its own says in the middle what its row would.
  const only = entries.length === 1 ? entries[0] : undefined;
  const note = only && !header ? noteOf(only) : null;
  const drawing = items.length > 0 && note === null;
  useLayoutEffect(() => {
    const at = handle.current?.getInstance();
    const box = root.current;
    if (!drawing || !at || !box) return;
    // Reachable by keyboard, which scrolls it.
    box.tabIndex = 0;
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", name);
    return keeper.attach(at, box);
  }, [keeper, name, drawing]);
  useLayoutEffect(() => { settle.current?.(); }, [entries, items]);
  useLayoutEffect(() => { if (saved.place) keeper.restore(saved.place); }, [keeper, saved]);
  const revealed = useRef(saved.reveal);
  useLayoutEffect(() => {
    if (!marked || followed === undefined || followed === revealed.current) return;
    revealed.current = followed;
    if ("start" in marked) keeper.reveal(marked.path, marked.side, marked.start);
    else keeper.reveal(marked.path, "head", 0);
  }, [keeper, marked, followed]);
  // What the reader folded is kept too.
  const unchanged = useRef(folds);
  useEffect(() => {
    if (unchanged.current === folds) return;
    unchanged.current = folds;
    keeper.flush();
  }, [keeper, folds]);

  // The files in view are read, those in front first.
  const foldedNow = useRef(isFolded);
  useLayoutEffect(() => { foldedNow.current = isFolded; });
  const began = useRef(new WeakSet<() => void>());
  const read = useCallback(() => {
    const at = handle.current?.getInstance();
    const box = root.current;
    const now = new Map(models.get().map((entry) => [entry.id, entry]));
    const isReading = ({ file }: DiffEntry) => file.load !== undefined && file.error === undefined && began.current.has(file.load);
    let free = READS - [...now.values()].filter(isReading).length;
    const { top, bottom } = box?.getBoundingClientRect() ?? { top: 0, bottom: 0 };
    const near = !at ? [...now.values()].slice(0, 1).map((entry) => ({ entry, away: 0 })) : at.getRenderedItems().map(({ id, element }) => {
      const here = element.getBoundingClientRect();
      return { entry: now.get(id), away: here.bottom <= top ? 2 : here.top >= bottom ? 1 : 0 };
    }).sort((a, b) => a.away - b.away);
    for (const { entry } of near) {
      if (free <= 0) return;
      const load = entry?.file.load;
      if (!load || began.current.has(load) || foldedNow.current(entry)) continue;
      began.current.add(load);
      free--;
      load();
    }
  }, [models]);
  useEffect(read, [read, entries, folds, folded]);
  const frame = useRef(0);
  // Also once a file was drawn, which the library does after the scroll that brings it into view.
  const scrolled = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      read();
    });
  }, [read]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); }, []);

  const wraps = wrap && !entries.some((entry) => entry.drawn?.long);
  const [unread, setUnread] = useState<Readonly<Record<string, string>>>({});
  // While all lines are wanted the library asks for a file's again each time it draws one that
  // failed. Its question stays open until that ends.
  const ended = useRef<Promise<void> | null>(null);
  // Before the library draws, in the layout effects of its own component.
  useInsertionEffect(() => {
    if (!whole) return;
    let end = () => {};
    ended.current = new Promise((done) => { end = done; });
    return () => {
      ended.current = null;
      end();
    };
  }, [whole]);
  const loadDiffFiles = useCallback<FileDiffContentsLoader>(async (diff) => {
    const entry = models.get().find((one) => one.drawn?.diff === diff);
    const expand = entry?.file.expand;
    const unknown = "the diff does not say where they are";
    if (!expand && ended.current) {
      await ended.current;
      throw new Error(unknown);
    }
    try {
      if (!entry || !expand) throw new Error(unknown);
      const head = await expand();
      const newFile = { name: diff.name, contents: head };
      if (diff.type === "rename-pure") return { oldFile: null, newFile };
      const base = oldFromNew(diff, head);
      if (base === null) throw new Error("the file is not the one that was compared");
      setUnread(({ [entry.id]: _, ...others }) => others);
      return { oldFile: { name: diff.prevName ?? diff.name, contents: base }, newFile };
    } catch (e) {
      if (entry) setUnread((now) => ({ ...now, [entry.id]: e instanceof Error ? e.message : String(e) }));
      queueMicrotask(keeper.wholeRead);
      await ended.current;
      throw e;
    }
  }, [models, keeper]);
  const expands = entries.some(({ file }) => file.expand);

  const [picked, setPicked] = useState<Picked | null>(null);
  const pick = useCallback((id: string, range: SelectedLineRange, text: boolean) => {
    const of = models.get().find((entry) => entry.id === id)?.drawn?.of;
    setPicked(of ? { id, range, text, of } : null);
  }, [models]);
  const pickedIn = picked && entries.find(({ id }) => id === picked.id)?.drawn;
  if (picked && pickedIn?.of !== picked.of) setPicked(pickedIn ? moved(picked, pickedIn.of) : null);
  // The marked lines, as they were given for what is shown of their file.
  const [mark, setMark] = useState<{ key: string; lines: CodeViewLineSelection | null }>({ key: "", lines: null });
  const asked = marked && "start" in marked ? marked : null;
  const markedIn = asked && entries.find(({ file }) => file.path === asked.path);
  const key = markedIn ? [asked.path, asked.side, asked.start, asked.end, asked.endSide].join("\n") : "";
  if (mark.key !== key && (!markedIn || markedIn.current)) {
    setMark({ key, lines: markedIn ? { id: markedIn.id, range: rangeOf(asked) } : null });
    if (markedIn) setPicked(null);
  }
  const selectable = onSelect !== undefined;
  // The library takes a selected line away when it is clicked again. A click on the marked lines,
  // which are the page's and not the reader's, selects them instead.
  const markNow = useRef(mark.lines);
  useLayoutEffect(() => { markNow.current = mark.lines; });
  const unpick = useCallback((id: string) => {
    setPicked((now) => {
      const at = markNow.current;
      const of = !now && at?.id === id && models.get().find((entry) => entry.id === id)?.drawn?.of;
      return at && of ? { id, range: at.range, text: false, of } : null;
    });
  }, [models]);
  useEffect(() => {
    if (!selectable) return;
    let had = false;
    let inside = false;
    let byNumber = false;
    const selected = (): { id: string; range: SelectedLineRange } | null => {
      for (const [id, { box }] of drawn.current) {
        const range = box.isConnected && box.shadowRoot && diffLinesOfSelection(box.shadowRoot);
        if (range) return { id, range };
      }
      return null;
    };
    const take = (cleared: boolean) => {
      const now = selected();
      if (now) pick(now.id, now.range, true);
      else if (cleared) setPicked((last) => (last?.text ? null : last));
    };
    const down = (e: PointerEvent) => {
      had = selected() !== null;
      inside = !!root.current && e.composedPath().includes(root.current);
      byNumber = onLineNumber(e);
    };
    // Read on release, for the reasons that CodeBody gives.
    const up = () => { if (!byNumber) setTimeout(() => { take(inside || had); }); };
    const key = () => { take(false); };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("keyup", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("keyup", key, true);
    };
  }, [selectable, pick]);
  const told = useRef<string | null>(null);
  const tell = useEffectEvent((now: Picked | null) => {
    const entry = now && byId.get(now.id);
    const lines = now && entry?.drawn ? selectionOf(entry.file.path, entry.drawn.diff, now.range, split) : null;
    const said = lines && JSON.stringify(lines);
    if (said === told.current) return;
    told.current = said;
    onSelect?.(lines);
  });
  useEffect(() => { tell(picked); }, [picked]);
  // The next diff starts with nothing selected.
  useEffect(() => () => { tell(null); }, []);

  const [ready, setReady] = useState(false);
  const look = () => {
    if (ready || (!files && !cut) || !entries.every((entry) => entry.drawn !== null || (entry.file.binary || entry.file.error !== undefined || !drawn.current.has(entry.id)))) return;
    if ([...drawn.current].every(([id, { fileDiff, renderer }]) => closedNow(id) || isPlain(fileDiff) || isColoured(renderer))) setReady(true);
  };
  const closedNow = (id: string) => {
    const entry = byId.get(id);
    return !entry || closed(entry);
  };
  const latest = useRef(look);
  useEffect(() => {
    latest.current = look;
    look();
  });
  const keepSelection = useKeptSelection(false);
  const keepSideways = useKeptSideways();
  const options = useMemo((): CodeViewReactOptions<string, undefined> => ({
    theme: SLOT_THEME, unsafeCSS: SLOT_SHADOW_CSS,
    diffStyle: split ? "split" : "unified", overflow: wraps ? "wrap" : "scroll",
    disableFileHeader: !header, stickyHeaders: header, expandUnchanged: whole, diffIndicators: "bars", lineDiffType: "word-alt",
    itemMetrics: { lineHeight: LINE_HEIGHT, diffHeaderHeight: ROW_HEIGHT },
    layout: { paddingTop: 0, paddingBottom: 0, gap: 0 },
    onPostRender: (box: HTMLElement, _: unknown, phase: string, { item, instance }: { item: { id: string }; instance: unknown }) => {
      if (phase === "unmount") { drawn.current.delete(item.id); return; }
      // Not in its types.
      const { hunksRenderer: renderer, fileDiff } = instance as { hunksRenderer: DiffHunksRenderer; fileDiff: FileDiffMetadata };
      drawn.current.set(item.id, { fileDiff, renderer, box });
      keepSideways(box);
      keepSelection(box, undefined, item.id);
      if (!fileDiff.isPartial) keeper.wholeRead();
      queueMicrotask(() => { latest.current(); });
      scrolled();
    },
    // Without it the library shows no way to more lines, and throws when it is asked for them all.
    ...((expands || whole) && { loadDiffFiles }),
    ...(selectable && { enableLineSelection: true, onLineSelectionEnd: (range: SelectedLineRange | null, { item }: { item: { id: string } }) => { if (range) pick(item.id, range, false); else unpick(item.id); } }),
  }), [split, wraps, whole, header, keepSideways, keepSelection, keeper, scrolled, expands, loadDiffFiles, selectable, pick, unpick]);

  const fold = useCallback((entry: DiffEntry) => {
    const { path } = entry.file;
    const next = !isFolded(entry);
    if (folded?.[path] === undefined) setFolds((now) => ({ ...now, [entry.id]: next }));
    onFold?.(path, next);
  }, [isFolded, folded, onFold]);
  // The app's find: the files that were read, and their rows. One that the reader folded opens
  // for a match in it. One that the page keeps folded, and does not hear of, stays so.
  const [finding] = useState(() => new DiffFind());
  const [goal, setGoal] = useState<FoundAt | null>(null);
  useLayoutEffect(() => { if (goal) keeper.reveal(goal.id, goal.side, goal.line); }, [keeper, goal]);
  useFind(root, drawing ? {
    texts: () => finding.texts(entries, header, (entry) => !onFold && folded?.[entry.file.path] === true),
    element: (index) => finding.element(index, (id) => drawn.current.get(id)?.box),
    reveal: (index) => {
      const at = finding.at(index);
      const entry = at && byId.get(at.id);
      if (!entry) return;
      if (at.line > 0 && isFolded(entry)) fold(entry);
      setGoal({ ...at });
    },
  } : null);
  const rows = useMemo((): Rows => ({ entries: byId, folded: isFolded, fold, unread, actions }), [byId, isFolded, fold, unread, actions]);
  const contents = useMemo(() => new Map(inserts?.map((insert) => [`${insert.path}\n${keyOf(insert)}`, insert.content])), [inserts]);

  return (
    <RowsContext value={rows}>
      <div className={["cf-code-view cf-page-diff", className].filter(Boolean).join(" ")} data-cf-loading={ready ? undefined : ""}>
        {only && note !== null && (
          <div className="flex flex-col items-center gap-1 p-6 text-center text-caption"><p>{note}</p>{problemOf(only, undefined) && <p>{problemOf(only, undefined)}</p>}<Retry load={only.file.error === undefined ? undefined : only.file.load} /></div>
        )}
        {!files && !cut && <span role="status">Loading diff…</span>}
        {drawing && (
          <WorkerPoolContext.Provider value={pool}>
            <CodeView ref={handle} containerRef={root} items={items} options={options} selectedLines={picked && !picked.text ? { id: picked.id, range: picked.range } : mark.lines} onScroll={scrolled} renderCustomHeader={header ? rowOf : undefined} renderAnnotation={(at, item) => contents.get(`${byId.get(item.id)?.file.path ?? ""}\n${at.metadata}`)} />
          </WorkerPoolContext.Provider>
        )}
      </div>
    </RowsContext>
  );
}

const rowOf = (item: { id: string }) => <DiffFileRow id={item.id} />;

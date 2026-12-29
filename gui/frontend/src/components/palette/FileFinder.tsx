import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { statusColor } from "@/lib/changes";
import { absolutePath, changeStatuses, emptyGroups, MAX_WORDS, parseFinderQuery, searchRows, type FinderCheckout, type FinderGroup, type FinderRow, type Run } from "@/lib/fileFinder";
import { INCLUDED_CAPPED_NOTE } from "@/lib/textSearch";
import { useFirstRowSelection } from "@/lib/useFirstRowSelection";
import { cn } from "@/lib/utils";
import { openFoundFile, pressFoundFile, tagFoundFile } from "@/stores/fileFinder";
import { pickRow, useGotoPickStore } from "@/stores/gotoPick";
import { threadTarget } from "@/shell/host";
import { useRecentFiles } from "@/stores/recentFiles";
import { useUiStore } from "@/stores/ui";
import { FinderModeSwitch } from "./FinderModeSwitch";
import { PickLead } from "./GotoList";
import { TextFinder, type TextOptions } from "./TextFinder";
import { useCheckoutChanges, useFinderCheckouts, useFinderScopeName, useFinderSearch, useOpenFilePaths, type FindFilesFn } from "./useFileFinder";
import { PreviewCache, type ReadFileFn, type SearchTextFn } from "./useTextSearch";

/** Text runs, the matched ones semibold in the foreground colour (the rest stays regular, so they stand out). */
function Runs({ runs }: { runs: readonly Run[] }) {
  return (
    <>
      {runs.map((r, i) =>
        r.hit ? (
          <span key={i} className="font-semibold text-cf-text" data-hit="">
            {r.text}
          </span>
        ) : (
          <span key={i}>{r.text}</span>
        ),
      )}
    </>
  );
}

/**
 * One file, text only: its name (matched letters bold), its directory dimmed and cut from
 * the left so the end stays; on the right `ignored` when git ignores it (an include pattern
 * brought it in), `open` when the panel has its tab, the project's
 * name in a thread with several (matched letters bold), and its git status letter in a
 * fixed column (always reserved with several projects, so the names line up).
 */
function FinderItem({ row, multi, onOpen, onPress }: { row: FinderRow; multi: boolean; onOpen: (r: FinderRow) => void; onPress: (r: FinderRow) => void }) {
  return (
    <CommandItem
      value={row.key}
      onPointerDown={() => {
        onPress(row);
      }}
      onSelect={() => {
        onOpen(row);
      }}
      className="gap-3"
      data-testid="finder-row"
      data-path={row.path}
      data-project={row.projectId}
    >
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="max-w-full shrink-0 truncate font-normal text-cf-text" data-testid="finder-name">
          <Runs runs={row.name} />
        </span>
        {row.dir && (
          <span className="min-w-0 truncate text-left text-caption text-cf-text-muted [direction:rtl]" data-testid="finder-dir">
            {`‎${row.dir}‎`}
          </span>
        )}
      </span>
      {row.ignored && (
        <span className="shrink-0 text-caption text-cf-text-muted" data-testid="finder-ignored">
          ignored
        </span>
      )}
      {row.open && (
        <span className="shrink-0 text-caption text-cf-text-muted" data-testid="finder-open">
          open
        </span>
      )}
      {row.project && (
        <span className="max-w-[40%] shrink-0 truncate text-caption text-cf-text-muted" data-testid="finder-project">
          <Runs runs={row.project} />
        </span>
      )}
      {(multi || row.status) && (
        <span className={cn("w-3 shrink-0 text-center font-mono text-caption", statusColor[row.status] ?? "text-cf-text-muted")} data-testid="finder-status" data-status={row.status || undefined}>
          {row.status}
        </span>
      )}
    </CommandItem>
  );
}

/** The Text mode's note, as the Files mode's footer starts with it. */
const FILES_CAPPED_NOTE = INCLUDED_CAPPED_NOTE.charAt(0).toUpperCase() + INCLUDED_CAPPED_NOTE.slice(1);

/** The Files mode's footer: a line on what the search left out (as the Text mode's status notes), then the keys. */
function Hints({ note, picking = false }: { note?: string; picking?: boolean }) {
  return (
    <div className="shrink-0 border-t" data-testid="finder-hints">
      {note && (
        <p className="truncate px-3 pt-1.5 text-caption-sm text-cf-text-muted" data-testid="finder-note">
          {note}
        </p>
      )}
      <div className="flex items-center gap-3 px-3 py-1.5 text-caption-sm">
        <span className="flex items-center gap-1">
          <Kbd size="sm">↑</Kbd>
          <Kbd size="sm">↓</Kbd> move
        </span>
        <span className="flex items-center gap-1">
          <Kbd size="sm">⏎</Kbd> {picking ? "pick" : "open"}
        </span>
        {!picking && (
          <>
            <span className="flex items-center gap-1">
              <Kbd size="sm">⌘</Kbd>
              <Kbd size="sm">⏎</Kbd> @ in prompt
            </span>
            <span className="flex items-center gap-1">
              <Kbd size="sm">tab</Kbd> search text
            </span>
          </>
        )}
        <span className="ml-auto flex items-center gap-1">
          <Kbd size="sm">esc</Kbd> close
        </span>
      </div>
    </div>
  );
}

/**
 * The file finder (file.goto, cmd+P, and file.goto --text, cmd+shift+P): the palette's chrome
 * over a thread's checkouts, in two modes. Files finds a file by name; Text (TextFinder)
 * finds lines of the files' text, in the thread search dialog's wider shape. Tab or the
 * switch in the header changes the mode and keeps the typed query; the Text mode's toggles
 * and the files its preview read last as long as the finder is open.
 */
export function FileFinder({ threadId, search, searchText, readFile }: { threadId: string; search?: FindFilesFn; searchText?: SearchTextFn; readFile?: ReadFileFn }) {
  const mode = useUiStore((s) => s.palette.fileMode ?? "files");
  // What file.goto --query starts it with.
  const [input, setInput] = useState(() => useUiStore.getState().palette.query);
  const [options, setOptions] = useState<TextOptions>({ matchCase: false, wholeWord: false, regex: false });
  const [cache] = useState(() => new PreviewCache());
  const { checkouts, names, git } = useFinderCheckouts(threadId);
  const scope = useFinderScopeName(threadId, names, checkouts[0]?.projectId ?? "");
  const switchMode = useCallback(() => {
    useUiStore.getState().setFileFinderMode(useUiStore.getState().palette.fileMode === "text" ? "files" : "text");
  }, []);
  if (mode === "text")
    return (
      <TextFinder
        threadId={threadId}
        sources={checkouts}
        names={names}
        multi={checkouts.length > 1}
        scope={scope}
        input={input}
        setInput={setInput}
        options={options}
        setOptions={setOptions}
        switchMode={switchMode}
        cache={cache}
        {...(searchText ? { search: searchText } : {})}
        {...(readFile ? { read: readFile } : {})}
      />
    );
  return <FilesMode threadId={threadId} input={input} setInput={setInput} checkouts={checkouts} names={names} git={git} scope={scope} switchMode={switchMode} {...(search ? { search } : {})} />;
}

/**
 * The Files mode: an empty query lists the files changed in the thread and the panel's
 * recently opened files; a query lists the daemon's ranked matches across the checkouts
 * (lib/fileFinder.ts). Enter opens the file in a tab beside the thread (at the line of a
 * trailing `:<line>`), ⌘⏎ puts it in the prompt as an @ file (at that line).
 */
function FilesMode({
  threadId,
  input,
  setInput,
  checkouts,
  names,
  git,
  scope,
  switchMode,
  search,
}: {
  threadId: string;
  input: string;
  setInput: (v: string) => void;
  checkouts: readonly FinderCheckout[];
  names: Readonly<Record<string, string>>;
  git: ReadonlySet<string>;
  scope: string;
  switchMode: () => void;
  search?: FindFilesFn;
}) {
  const parsed = parseFinderQuery(input);
  const panelKey = threadTarget(threadId);
  const multi = checkouts.length > 1;
  const changes = useCheckoutChanges(checkouts, git);
  const openPaths = useOpenFilePaths(panelKey);
  const recent = useRecentFiles(panelKey);
  const sendable = parsed.tooMany ? "" : parsed.query;
  const found = useFinderSearch(checkouts, sendable, search);

  const ctx = useMemo(() => ({ names, multi, openPaths, statuses: changeStatuses(changes) }), [names, multi, openPaths, changes]);
  const searching = parsed.query !== "";
  const groups: FinderGroup[] = useMemo(() => {
    if (!searching) return emptyGroups(changes, recent, checkouts, ctx);
    if (parsed.tooMany || found.answered === null) return [];
    return [{ key: "results", heading: "", rows: searchRows(found.matches, ctx) }];
  }, [searching, parsed.tooMany, found, changes, recent, checkouts, ctx]);
  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);

  const rowKeys = useMemo(() => rows.map((r) => r.key), [rows]);
  const [selected, setSelected] = useFirstRowSelection(rowKeys);

  // A pick (stores/gotoPick): Enter picks the file for whoever asked, by its absolute path, and
  // opens nothing; neither the @ file nor the Text mode, and no recent file.
  const pick = useGotoPickStore((s) => s.pick);
  const open = (r: FinderRow) => {
    if (pick) pickRow(absolutePath(r.checkout, r.path));
    else openFoundFile(threadId, r, parsed.line);
  };
  const press = (r: FinderRow) => {
    if (!pick) pressFoundFile(threadId, r);
  };
  const tag = (r: FinderRow) => {
    tagFoundFile(threadId, r, parsed.line);
  };

  // The rows on screen answer an older query while the typed one's search is out (or still
  // debounced). Enter or ⌘⏎ then waits for the answer and takes its first row: typing a name
  // and pressing Enter at once must not open the previous query's file (nor do nothing on
  // the first query).
  const waiting = searching && !parsed.tooMany && found.answered !== parsed.query;
  const pending = useRef<{ query: string; tag: boolean } | null>(null);
  useEffect(() => {
    const p = pending.current;
    if (p === null) return;
    if (p.query !== parsed.query) {
      pending.current = null;
      return;
    }
    if (found.answered !== p.query) return;
    pending.current = null;
    const r = rows[0];
    if (r === undefined || found.error !== null) return;
    if (pick) pickRow(absolutePath(r.checkout, r.path));
    else if (p.tag) tagFoundFile(threadId, r, parsed.line);
    else openFoundFile(threadId, r, parsed.line);
  }, [found, rows, parsed.query, parsed.line, threadId, pick]);

  const status = parsed.tooMany
    ? `At most ${String(MAX_WORDS)} words`
    : searching
      ? found.error && found.answered === parsed.query
        ? null
        : waiting
          ? "Searching…"
          : "No matching files."
      : "No changed or recently opened files. Type to search.";

  return (
    <Command
      loop
      shouldFilter={false}
      value={selected}
      onValueChange={setSelected}
      data-testid="palette"
      data-mode="files"
      onKeyDown={(e) => {
        if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          if (!pick) switchMode();
          return;
        }
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
        if (waiting) {
          e.preventDefault();
          e.stopPropagation();
          pending.current = { query: parsed.query, tag: e.metaKey };
          return;
        }
        if (!e.metaKey) return;
        e.preventDefault();
        e.stopPropagation();
        const r = rows.find((x) => x.key === selected);
        if (r && !pick) tag(r);
      }}
    >
      <CommandInput
        autoFocus
        value={input}
        onValueChange={setInput}
        placeholder={`Go to file in ${scope}…`}
        data-testid="finder-input"
        {...(pick ? { leading: <PickLead kind="file" caller={pick.caller} /> } : { trailing: <FinderModeSwitch mode="files" onSwitch={switchMode} /> })}
      />
      <CommandList>
        {found.error && searching && !parsed.tooMany && (
          <p className="px-3 pt-2 text-caption text-cf-error-text" role="alert" data-testid="finder-error">
            Cannot search: {found.error}
          </p>
        )}
        {status !== null && (
          <CommandEmpty className="text-cf-text-muted" data-testid="finder-status-line">
            {status}
          </CommandEmpty>
        )}
        {groups.map((g) => (
          <CommandGroup key={g.key} heading={g.heading || undefined} data-testid={`finder-group-${g.key}`}>
            {g.rows.map((r) => (
              <FinderItem key={r.key} row={r} multi={multi} onOpen={open} onPress={press} />
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <Hints note={searching && !parsed.tooMany && found.includedCapped ? FILES_CAPPED_NOTE : undefined} picking={pick !== null} />
    </Command>
  );
}

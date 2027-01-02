import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { ChevronRight, CornerDownLeft } from "lucide-react";
import { callOf, type CommandView, type UiContextView } from "@/api/command";
import { errorMessage } from "@/api/stream";
import { entryPath } from "@/palette/paths";
import { PathSuggestions, PickFolderButton } from "./pathCompletion";
import { usePathCompletion } from "./usePathListing";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ProjectPicker } from "@/components/compose/ProjectPicker";
import { PromptsPicker } from "./PromptsPicker";
import { RunInPicker } from "./RunInPicker";
import { FileFinder } from "./FileFinder";
import { GotoThread } from "./GotoThread";
import { GotoPullRequest } from "./GotoPullRequest";
import { PluginPicker } from "./PluginPicker";
import { SearchDialog } from "@/components/search/SearchDialog";
import { inPalette, invokeStarted, isStartable, presentAfterPrompts, presentCommand, presentInPalette } from "@/keys/bindings";
import { formatChord } from "@/keys/chord";
import { argChoices, groupByCategory, previousArg, promptedArgs, startPrompt, submitArg, UNSET_CHOICE, type ArgPrompt } from "@/palette/args";
import { liveChoices, pathPlaceholder } from "@/palette/liveArgs";
import { rankCommands } from "@/palette/rank";
import { awaitsPick, startSubjectPick, subjectRows } from "@/palette/subjectPicks";
import { refreshCommands, useCommandsStore } from "@/stores/commands";
import { contextKey, getUiContext } from "@/stores/context";
import { jumpsToPullRequests } from "@/stores/gotoPullRequest";
import { useSearchDialogStore } from "@/stores/searchDialog";
import { requestPaneFocus } from "@/stores/shellView";
import { notePaletteClose, useGotoPickStore } from "@/stores/gotoPick";
import { paletteAnswers, takePaletteAsk } from "@/stores/paletteAsk";
import { takePaletteRestore, useUiStore } from "@/stores/ui";
import { cn } from "@/lib/utils";

function CommandRow({ c, onPick }: { c: CommandView; onPick: (c: CommandView) => void }) {
  const call = callOf(c);
  // A "…" row asks first what the command acts on, and its caption is the command's name.
  const asks = c.picks !== undefined || promptedArgs(c).length > 0;
  return (
    <CommandItem
      value={call}
      keywords={[c.title, c.category]}
      onSelect={() => {
        onPick(c);
      }}
      data-command={call}
    >
      <span className="truncate">{c.title}</span>
      {asks && <ChevronRight className="size-3.5 text-cf-text-muted" aria-label="asks for input" />}
      <span className="truncate text-caption">{c.picks ? c.name : call}</span>
      {c.keybindings[0] && <CommandShortcut>{formatChord(c.keybindings[0])}</CommandShortcut>}
    </CommandItem>
  );
}

/** Item to highlight when an arg prompt starts: the default choice, else the first, else submit. */
function initialSelection(p: ArgPrompt, choices: readonly string[] | null): string {
  const spec = p.specs[p.index];
  if (!spec || !choices) return "__submit";
  return choices.includes(spec.defaultValue) ? spec.defaultValue : (choices[0] ?? "");
}

interface BodyProps {
  initialQuery: string;
  initialCommand: string | null;
  /** The context to list and invoke in; default: the selection's when the palette opens. */
  initialContext?: UiContextView;
  close: () => void;
}

/** Drops a key or click that reaches the palette after it closed (its exit animation keeps it mounted). */
function swallowWhileClosing(e: SyntheticEvent): void {
  if (useUiStore.getState().palette.open) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Palette contents for one opening. Remounted on every open (fresh state). */
function PaletteBody({ initialQuery, initialCommand, initialContext, close }: BodyProps) {
  // Snapshot the context when the palette opens: that's what the user was looking at.
  const [context] = useState<UiContextView>(() => initialContext ?? getUiContext());
  const commands = useCommandsStore((s) => s.commands);
  const loading = useCommandsStore((s) => s.loading);
  const error = useCommandsStore((s) => s.error);
  const [query, setQuery] = useState(initialQuery);
  const [prompt, setPrompt] = useState<ArgPrompt | null>(null);
  const [argError, setArgError] = useState<string | null>(null);
  const [pendingCommand, setPendingCommand] = useState(initialCommand);
  const rootRef = useRef<HTMLDivElement>(null);
  // The list is fresh once a List for this palette's context has completed.
  const fresh = useCommandsStore((s) => !s.loading && s.contextKey === contextKey(context));
  // Enter pressed before the list was fresh: take the highlighted item once it is.
  const pendingEnter = useRef(false);

  useEffect(() => {
    void refreshCommands(context);
  }, [context]);

  const available = useMemo(() => commands.filter((c) => inPalette(c) && !awaitsPick(c, context)), [commands, context]);
  // A query lists one flat group ranked by rankCommands; categories only for an empty one.
  const searching = !prompt && query.trim() !== "";
  // The "…" rows that pick what a command acts on: with something in front, a query's only, and none
  // that reads as a row listed already (thread.move's title asks for more by itself): no twins.
  const listed = useMemo(() => {
    const titles = new Set(available.map((c) => c.title));
    return [...available, ...subjectRows(commands, context, searching).filter((r) => !titles.has(r.title))];
  }, [available, commands, context, searching]);
  const groups = useMemo(() => groupByCategory(listed), [listed]);
  const ranked = useMemo(() => (searching ? rankCommands(listed, query) : []), [searching, listed, query]);

  const invoke = (c: CommandView, values: Record<string, string>) => {
    // Edit Action: its editor, with the action its prompt gave.
    const shown = presentAfterPrompts(callOf(c), values);
    // Taken before the close, which would answer a caller's ask as closed: this run answers it.
    const answer = shown ? null : takePaletteAsk(c.name);
    close();
    if (answer) void answer(values, context);
    else if (!shown) invokeStarted(c.name, values, context);
  };

  const enterPrompt = (p: ArgPrompt) => {
    pendingEnter.current = false;
    setPrompt(p);
    setQuery("");
    setArgError(null);
  };

  const pick = (c: CommandView) => {
    // Closed already (a second Enter or click while it animates out): this opening has acted.
    if (!useUiStore.getState().palette.open) return;
    // A "…" row: the pick of what it acts on first (palette/subjectPicks).
    if (c.picks) {
      startSubjectPick(c);
      return;
    }
    // thread.new: the project picker replaces the model/effort prompts.
    if (presentInPalette(callOf(c))) {
      close();
      return;
    }
    const p = startPrompt(c);
    if (p.specs.length === 0) {
      // Commands with their own UI (e.g. the update dialog) present themselves.
      if (presentCommand(callOf(c))) {
        close();
        return;
      }
      invoke(c, p.values);
      return;
    }
    enterPrompt(p);
  };

  // A keybinding (or the sidebar "+") can open the palette straight into a command's arg
  // prompts. Adjusts state during render once the daemon's list has it.
  // The caller named the command, so one the list leaves out (NoPalette: the Plugins page's
  // "Add a dev plugin") is found too, as long as it can start here.
  // With a given context, wait for that context's list (the current one may not have it).
  // Only a command with args to ask is opened this way (startCommand runs one with none), and
  // the prompted args do not depend on the context, so there is never one to run from here.
  // What was typed while the list loaded was the prompt's answer: the query stays.
  if (pendingCommand && (!initialContext || fresh)) {
    const c = commands.find((x) => callOf(x) === pendingCommand && isStartable(x));
    if (c) {
      setPendingCommand(null);
      const p = startPrompt(c);
      if (p.specs.length > 0) setPrompt(p);
    }
  }

  useEffect(() => {
    if (!pendingEnter.current || !fresh) return;
    // cmdk highlights the best match in a layout effect after the list changes and does
    // not report automatic highlights through onValueChange, so read it from the DOM.
    const raf = requestAnimationFrame(() => {
      const name = rootRef.current?.querySelector('[cmdk-item][data-selected="true"]')?.getAttribute("data-value");
      if (prompt) {
        pendingEnter.current = false;
        if (name) submit(name === "__submit" ? query : name);
        return;
      }
      const c = listed.find((x) => callOf(x) === name);
      if (!c) return;
      pendingEnter.current = false;
      pick(c);
    });
    return () => {
      cancelAnimationFrame(raf);
    };
    // oxlint-disable-next-line react/exhaustive-deps
  }, [fresh, listed, prompt]);

  const submit = (raw: string) => {
    if (!prompt || !useUiStore.getState().palette.open) return;
    const step = submitArg(prompt, raw);
    if (step.kind === "error") {
      setArgError(step.error);
      return;
    }
    if (step.kind === "done") invoke(prompt.command, step.values);
    else enterPrompt(step.prompt);
  };

  const back = () => {
    if (!prompt) return;
    const prev = previousArg(prompt);
    if (prev) enterPrompt(prev);
    // A caller's step: its command list is not what was asked for, so going back out closes it.
    else if (paletteAnswers(prompt.command.name)) close();
    else {
      setPrompt(null);
      setQuery("");
      setArgError(null);
    }
  };

  const spec = prompt?.specs[prompt.index];
  // A live pick list (palette/liveArgs) is read once, when its step opens.
  const live = useMemo(() => (prompt && spec ? liveChoices(callOf(prompt.command), spec.name, context) : null), [prompt, spec, context]);
  const choices = live ? live.map((c) => c.value) : spec ? argChoices(spec) : null;
  const asPath = prompt && spec ? pathPlaceholder(callOf(prompt.command), spec.name) : undefined;
  const isPath = spec?.type === "path" || asPath !== undefined;
  const changeQuery = (v: string) => {
    setQuery(v);
    setArgError(null);
  };
  // An input method composing: what it shows is not typed yet, so the list stays the command
  // list until it commits (compositionend), and the field is not swapped under it.
  const composing = useRef<{ fromEmpty: boolean } | null>(null);
  // The command list's field, empty, given its first characters: "#", or a digit no command
  // matches, makes the palette Go to Pull Request with them. Not while a named command's prompt is on
  // its way: they start its answer.
  const jumpIfNumber = (typed: string) => {
    if (prompt || (pendingCommand && !fresh) || !jumpsToPullRequests(typed, available)) return false;
    useUiStore.getState().jumpToPullRequests(typed);
    return true;
  };
  const onQueryInput = (v: string) => {
    if (composing.current === null && query === "" && jumpIfNumber(v)) return;
    changeQuery(v);
  };

  const { paths, host, handleKey, chooseFolder } = usePathCompletion({
    query,
    enabled: isPath,
    rootRef,
    replace: (from, next) => {
      setQuery((cur) => (cur === from ? next : cur));
      setArgError(null);
    },
  });

  const pickFolder = async () => {
    try {
      const picked = await chooseFolder();
      if (picked) changeQuery(picked);
    } catch (err) {
      setArgError(errorMessage(err));
    }
    rootRef.current?.querySelector("input")?.focus();
  };

  return (
    <Command
      // Remount per step so cmdk's highlight starts on a valid item (the default choice).
      key={prompt ? `${callOf(prompt.command)}:${String(prompt.index)}` : "commands"}
      defaultValue={prompt ? initialSelection(prompt, choices) : undefined}
      loop
      // Commands are ranked here (rankCommands); cmdk filters the arg choices.
      shouldFilter={prompt ? choices !== null : false}
      ref={rootRef}
      onKeyDown={(e) => {
        if (!prompt && e.key === "Enter" && !fresh) {
          e.preventDefault();
          pendingEnter.current = true;
          return;
        }
        if (prompt && e.key === "Backspace" && query === "") {
          e.preventDefault();
          back();
          return;
        }
        handleKey(e);
      }}
      onCompositionStart={() => {
        composing.current = { fromEmpty: query === "" };
      }}
      onCompositionEnd={(e) => {
        const fromEmpty = composing.current?.fromEmpty === true;
        composing.current = null;
        if (fromEmpty && e.target instanceof HTMLInputElement) jumpIfNumber(e.target.value);
      }}
      data-testid="palette"
      data-mode={prompt ? "args" : "commands"}
    >
      <CommandInput
        autoFocus
        value={query}
        onValueChange={onQueryInput}
        trailing={
          isPath && host ? (
            <PickFolderButton
              onClick={() => {
                void pickFolder();
              }}
            />
          ) : undefined
        }
        placeholder={spec ? asPath ?? (spec.description || `${spec.name}${spec.type === "path" ? " (path)" : ""}`) : "Type a command…"}
        leading={
          prompt && spec ? (
            <span className="flex shrink-0 items-center gap-1 text-body-sm whitespace-nowrap">
              <span className="rounded-sm bg-cf-control-hover px-1.5 py-0.5 text-cf-text">{prompt.command.title}</span>
              <ChevronRight className="size-3 text-cf-text-muted" />
              <span className="font-mono text-cf-text-muted">{spec.name}</span>
              <span className="text-cf-text-muted tabular-nums">
                {prompt.index + 1}/{prompt.specs.length}
              </span>
            </span>
          ) : undefined
        }
      />
      <CommandList>
        {!prompt && (
          <>
            <CommandEmpty>{loading && available.length === 0 ? "Loading commands…" : error ? `Cannot list commands: ${error}` : "No matching commands."}</CommandEmpty>
            {searching ? (
              <CommandGroup heading="Results">
                {ranked.map((c) => (
                  <CommandRow key={callOf(c)} c={c} onPick={pick} />
                ))}
              </CommandGroup>
            ) : (
              groups.map(([category, list]) => (
                <CommandGroup key={category} heading={category}>
                  {list.map((c) => (
                    <CommandRow key={callOf(c)} c={c} onPick={pick} />
                  ))}
                </CommandGroup>
              ))
            )}
          </>
        )}
        {prompt && spec && live && (
          <>
            <CommandEmpty>No matching values.</CommandEmpty>
            <CommandGroup heading={spec.description || spec.name}>
              {live.map((c) => (
                <CommandItem
                  key={c.value}
                  value={c.value}
                  keywords={[c.label]}
                  onSelect={() => {
                    submit(c.value);
                  }}
                >
                  <span className="truncate">{c.label}</span>
                  {c.hint && <span className="ml-auto text-caption text-cf-text-muted tabular-nums">{c.hint}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {prompt && spec && !live && choices && (
          <>
            <CommandEmpty>No matching values.</CommandEmpty>
            <CommandGroup heading={spec.description || spec.name}>
              {choices.map((v) => (
                <CommandItem
                  key={v}
                  value={v}
                  keywords={v === UNSET_CHOICE ? ["default"] : undefined}
                  onSelect={() => {
                    submit(v);
                  }}
                >
                  {spec.type === "bool" ? (v === "true" ? "Yes" : "No") : v === UNSET_CHOICE ? <span className="text-cf-text-muted">Default (not set)</span> : v}
                  {v === spec.defaultValue && <span className="text-caption">default</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {prompt && spec && !choices && (
          <CommandGroup heading={asPath ?? (spec.description || spec.name)}>
            <CommandItem
              value="__submit"
              onSelect={() => {
                submit(query);
              }}
            >
              <CornerDownLeft />
              {query ? (
                <span className="truncate">
                  Use <span className="font-mono">{query}</span>
                </span>
              ) : (
                <span className="text-cf-text-muted">{spec.defaultValue ? `Use default (${spec.defaultValue})` : `Enter ${spec.name}`}</span>
              )}
            </CommandItem>
          </CommandGroup>
        )}
        {isPath && (
          <PathSuggestions
            paths={paths}
            onPick={(name) => {
              submit(entryPath(query, name));
            }}
          />
        )}
      </CommandList>
      {(argError ?? prompt) && (
        <div className="flex items-center justify-between border-t px-3 py-1.5 text-caption">
          <span className={argError ? "text-cf-error-text" : "text-cf-text-muted"} role={argError ? "alert" : undefined}>
            {argError ?? (isPath ? "Tab completes · / opens the highlighted folder · ⌫ on empty input goes back · Esc cancels" : "⌫ on empty input goes back · Esc cancels")}
          </span>
        </div>
      )}
    </Command>
  );
}

export function CommandPalette() {
  const open = useUiStore((s) => s.palette.open);
  const query = useUiStore((s) => s.palette.query);
  const commandName = useUiStore((s) => s.palette.commandName);
  const page = useUiStore((s) => s.palette.page);
  const searchTargetSeq = useSearchDialogStore((s) => s.targetSeq);
  const runInThread = useUiStore((s) => s.palette.threadId ?? "");
  const textMode = useUiStore((s) => s.palette.page === "files" && s.palette.fileMode === "text");
  const context = useUiStore((s) => s.palette.context);
  const closePalette = useUiStore((s) => s.closePalette);
  const close = useCallback(() => {
    closePalette();
  }, [closePalette]);
  // Closed (by anything): the element Escape hands the keyboard back to takes it, unless
  // something else took it meanwhile (a tab the pick opened). The dialog's focus trap is off by now.
  // One that no longer takes it (a pane's body, focusable only while it had the keyboard) asks
  // its pane, which puts the keyboard back into its tab.
  useEffect(() => {
    if (open) return;
    const back = takePaletteRestore();
    if (!back) return;
    const now = document.activeElement;
    if (now !== null && now !== document.body && now.closest('[data-region="palette"]') === null) return;
    back.focus({ preventScroll: true });
    if (document.activeElement === back) return;
    const pane = back.closest<HTMLElement>('[data-testid="shell-pane"]')?.dataset.paneId;
    if (pane) requestPaneFocus(pane);
  }, [open]);
  // A pick (stores/gotoPick) says what is picked and for whom, and that nothing opens.
  const pick = useGotoPickStore((s) => s.pick);
  const picking = pick !== null && (page === "threads" || page === "pullrequests" || page === "files" || page === "picker");
  // A plugin's pick (picker.show) is named by the plugin that asks, then its title ("Hello: Say
  // hello to"): a title is the plugin's own words, which need not read on with a "for".
  const pickTitle = !pick ? "" : pick.kind === "item" ? [pick.caller, pick.purpose].filter(Boolean).join(": ") || "Pick a row" : pick.caller ? `Pick a ${pick.kind} for ${pick.caller}` : `Pick a ${pick.kind}`;
  const title = picking ? pickTitle : page === "projects" ? "New thread" : page === "runin" ? "Run thread in" : page === "prompts" ? "Previous prompts" : page === "files" ? (textMode ? "Search in files" : "Go to file") : page === "search" ? "Search threads" : page === "threads" ? "Go to thread" : page === "pullrequests" ? "Go to pull request" : "Command palette";
  const description = picking
    ? "The row you pick goes to who asked for it; nothing opens"
    : page === "projects"
      ? "Pick the project for a new thread"
      : page === "runin"
        ? "Pick the workspace member the thread moves to"
        : page === "prompts"
          ? "Pick a prompt you sent to put it in the composer"
          : page === "files"
            ? textMode
              ? "Find a line in the thread's files to open the file at it"
              : "Pick a file of the thread to open in a tab beside it"
            : page === "search"
              ? "Find threads by name and messages, and open one at the match"
              : page === "threads"
                ? "Pick a thread to open it"
                : page === "pullrequests"
                  ? "Pick a pull request to open it"
                  : "Run a command in the current context";
  return (
    <Dialog
      open={open}
      onOpenChange={(o, reason) => {
        // Escape or the backdrop: the keyboard goes back to what had it, and a pick hears which.
        if (o) return;
        notePaletteClose(reason);
        closePalette(true);
      }}
    >
      <DialogContent
        frame={false}
        // The Find dialog and the finder's Text mode are wider (about 1000px, clamped to the window) and lay out their own bodies.
        className={cn("overflow-hidden p-0 data-[state=closed]:pointer-events-none", page === "search" || textMode ? "w-[min(1000px,calc(100vw-2rem))] max-w-none" : "max-w-xl")}
        data-region="palette"
        // Closed but still on screen while it animates out: a second Enter or click must not
        // pick again (every page's pick runs once per opening).
        onKeyDownCapture={swallowWhileClosing}
        onClickCapture={swallowWhileClosing}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        {page === "projects" ? (
          <ProjectPicker close={close} />
        ) : page === "runin" ? (
          <RunInPicker threadId={runInThread} close={close} />
        ) : page === "prompts" ? (
          <PromptsPicker close={close} />
        ) : page === "files" ? (
          <FileFinder threadId={runInThread} />
        ) : page === "search" ? (
          <SearchDialog key={searchTargetSeq} />
        ) : page === "threads" ? (
          <GotoThread />
        ) : page === "pullrequests" ? (
          <GotoPullRequest />
        ) : page === "picker" ? (
          <PluginPicker />
        ) : (
          <PaletteBody key={`${query}\u0000${commandName ?? ""}`} initialQuery={query} initialCommand={commandName} initialContext={context} close={close} />
        )}
      </DialogContent>
    </Dialog>
  );
}

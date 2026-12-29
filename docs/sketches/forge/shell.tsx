import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import {
  ArchiveRestore,
  ArrowDownToLine,
  ArrowRightLeft,
  BookOpen,
  Boxes,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  Command as CommandIcon,
  Download,
  FileText,
  Flame,
  FolderGit2,
  GitBranch,
  History,
  Inbox,
  Info,
  ListChecks,
  MessageSquare,
  MessagesSquare,
  Moon,
  PanelLeft,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sun,
  Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { StatusCircle } from "@/components/status/StatusCircle";
import { PaneHeader } from "@/components/window/PaneHeader";
import { EmberPlace } from "@/ember/components/place/EmberPlace";
import { EmberLine } from "@/ember/components/EmberRow";
import { HeaderSparks } from "@/ember/components/EmberSparks";
import { cn } from "@/lib/utils";
import { useFlameState } from "./adapter";
import {
  active,
  assigned,
  count,
  decision,
  manager,
  openDecisions,
  owned,
  regular,
  request,
  stats,
  thread,
  type Model,
  type Thread,
} from "./model";
import {
  change,
  focus,
  get,
  go,
  mainThread,
  nextResults,
  open,
  saveCopy,
  set,
  sheet,
  small,
  tell,
  travel,
  useDemo,
  type Page,
} from "./demo";
import { IconButton, Menu, RightClick, type Option } from "./controls";

export function threadActions(m: Model, t: Thread): Option[] {
  const options: Option[] = [];
  const ember = t.role === "ember";
  const worker = assigned(m, t.id);
  if (t.settled) return [{ label: "Reopen Ember", icon: ArchiveRestore, run: () => reopen(t) }];
  if (ember) {
    options.push(
      { label: "Start focus…", icon: MessagesSquare, run: () => sheet("newFocus", t.id) },
      { label: "Add existing thread…", icon: Plus, run: () => sheet("adopt", "", t.id) },
      { label: "Edit brief…", icon: FileText, run: () => sheet("brief", t.id) },
      { label: "Ask across Forge…", icon: Send, run: () => sheet("ask", t.id) },
      { label: "View coordination", icon: History, run: () => sheet("activity", t.id) },
    );
  } else if (worker) {
    const parent = request(m, worker.request).owner;
    options.push({ label: "Go to manager", icon: Workflow, run: () => open(parent) });
    if (worker.from === "adopted")
      options.push({ label: "Return to Active…", icon: ArrowRightLeft, run: () => sheet("release", worker.id) });
  } else if (t.focus) {
    if (!t.focus.handed) options.push({ label: "Hand back…", icon: Send, run: () => sheet("handoff", t.id) });
    options.push({ label: "Go to owner", icon: Workflow, run: () => open(manager(m, decision(m, t.focus!.decision)).id) });
  } else {
    options.push({ label: "Promote to Ember…", icon: Flame, hint: "/ember", run: () => sheet("promote", t.id) });
    if (!owned(m, t.id).some((r) => !r.outcome) && !openDecisions(m, t.id).length && active(m).length)
      options.push({ label: "Move to Ember…", icon: ArrowRightLeft, run: () => sheet("adopt", t.id) });
  }
  if (ember || owned(m, t.id).length)
    options.push(
      { label: "Work board", icon: ListChecks, run: () => go("work", t.id) },
      { label: "Notebook", icon: BookOpen, run: () => go("notebook", t.id) },
    );
  options.push(null, { label: "Rename…", icon: Pencil, run: () => sheet("rename", t.id) });
  if (ember)
    options.push(
      { label: "Settle Ember…", icon: CheckCheck, run: () => sheet("settle", t.id) },
      { label: "Demote to thread…", icon: ArrowDownToLine, hint: "/demote", run: () => sheet("demote", t.id) },
    );
  return options;
}
export function reopen(t: Thread) {
  change((m) => {
    delete thread(m, t.id).settled;
  }, t.id);
  open(t.id);
  tell("Reopened " + t.title + ". No tasks restarted.");
}
function tour(): Option[] {
  const { model } = get();
  const promotable = regular(model).find((t) => t.id === "dictation") ?? regular(model)[0];
  const first = mainThread();
  const d = openDecisions(model)[0];
  return [
    {
      label: "Promote a thread",
      icon: Flame,
      run: () => {
        if (!promotable) return sheet("new");
        open(promotable.id);
        tell("Choose Promote to Ember or type /ember.");
      },
    },
    {
      label: "Discuss a decision",
      icon: CircleHelp,
      run: () => {
        if (d) focus(d.id);
        else go("needs");
      },
    },
    { label: "Adopt a thread", icon: ArrowRightLeft, run: () => (first ? sheet("adopt", "", first.id) : sheet("newEmber")) },
    {
      label: "Demote an Ember",
      icon: ArrowDownToLine,
      run: () => {
        if (!first) return sheet("newEmber");
        open(first.id);
        sheet("demote", first.id);
      },
    },
    { label: "Preview migration", icon: History, run: () => sheet("upgrade") },
    null,
    { label: "Simulate worker results", icon: Play, run: () => nextResults() },
    { label: "How to use this demo", icon: Info, run: () => sheet("about") },
    { label: "Save offline copy", icon: Download, run: saveCopy },
    { label: "Reset sample work…", icon: RotateCcw, run: () => sheet("reset") },
  ];
}
function watchWidth(notify: () => void) {
  const query = matchMedia("(max-width: 639px)");
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
export function TopBar() {
  const narrow = useSyncExternalStore(watchWidth, small);
  const { theme, page, past, future, saved, collapsed, drawer } = useDemo();
  const flame = useFlameState();
  return (
    <div className="top-bar">
      <div className="app-name">
        <span aria-hidden className="lights">
          <i />
          <i />
          <i />
        </span>
        Code Foundry
      </div>
      {page.view !== "design" && page.view !== "legacy" && (
        <IconButton
          label="Toggle sidebar"
          icon={PanelLeft}
          onClick={() => (small() ? set({ drawer: !drawer }) : set({ collapsed: !collapsed }))}
        />
      )}
      {narrow && !drawer && page.view !== "design" && page.view !== "legacy" && (
        <button className="small-perch" aria-label="Open Forge board" onClick={() => go("work")}>
          <EmberPlace name="rail" size="rail" state={flame} />
        </button>
      )}
      <div className="history-buttons">
        <IconButton label="Back" icon={ChevronLeft} disabled={!past.length} onClick={() => travel(true)} />
        <IconButton label="Forward" icon={ChevronRight} disabled={!future.length} onClick={() => travel(false)} />
      </div>
      <Button
        variant={page.view !== "design" ? "default" : "ghost"}
        size="sm"
        className="h-7 px-2"
        onClick={() => {
          if (page.view === "design" && past.length) travel(true);
          else open(mainThread()?.id ?? "resident");
        }}
      >
        <PanelLeft />
        Main
      </Button>
      <Button
        variant={page.view === "design" ? "default" : "ghost"}
        size="sm"
        className="h-7 px-2"
        onClick={() => {
          if (page.view !== "design") go("design");
          else set({ page: { view: "design", id: "" } });
        }}
      >
        <BookOpen />
        <span className="wide">Design decisions</span>
        <span className="narrow">Decisions</span>
      </Button>
      <div className="flex-1" />
      {!saved && <span className="text-caption-sm text-cf-warning-text">Session only</span>}
      <Menu label="Demo controls" options={tour()} className="gap-1 px-2">
        <Play className="size-3" />
        <span>Demo</span>
        <ChevronDown className="size-3" />
      </Menu>
      <IconButton
        label={theme === "dark" ? "Use light theme" : "Use dark theme"}
        icon={theme === "dark" ? Sun : Moon}
        onClick={() => set({ theme: theme === "dark" ? "light" : "dark" })}
      />
    </div>
  );
}
function drop(e: DragEvent, target?: string) {
  e.preventDefault();
  e.stopPropagation();
  e.currentTarget.removeAttribute("data-over");
  const id = e.dataTransfer.getData("application/x-forge-thread");
  const t = regular(get().model).find((t) => t.id === id);
  if (!t) return;
  if (target && (owned(get().model, id).some((r) => !r.outcome) || openDecisions(get().model, id).length))
    return tell("Transfer this thread’s requests before assigning it to another Ember.");
  if (target) sheet("adopt", id, target);
  else sheet("promote", id);
}
function dropZone(target?: string) {
  return {
    onDragOver(e: DragEvent) {
      if (!e.dataTransfer.types.includes("application/x-forge-thread")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      e.currentTarget.setAttribute("data-over", "true");
    },
    onDragLeave(e: DragEvent) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.removeAttribute("data-over");
    },
    onDrop: (e: DragEvent) => drop(e, target),
  };
}
function Row({ m, t, page }: { m: Model; t: Thread; page: Page }) {
  const selected = page.id === t.id;
  const ember = t.role === "ember";
  const s = stats(m, t.id);
  const options = threadActions(m, t);
  return (
    <RightClick options={options}>
      <div
        className={cn("sidebar-item", selected && "picked", ember && "lead-row")}
        data-move={t.id}
        {...(ember ? dropZone(t.id) : {})}
        draggable={t.role === "thread"}
        onDragStart={(e) => {
          e.dataTransfer.setData("application/x-forge-thread", t.id);
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <button className="row-hit" onClick={() => open(t.id)} aria-current={selected ? "page" : undefined}>
          {!ember && (
            <span className="flex items-center gap-1 text-caption-sm">
              {t.focus ? <MessageSquare className="size-3.5 text-cf-link" /> : <FolderGit2 className="size-3.5 text-cf-info-text" />}
              <span className="truncate">{t.focus ? "Focus" : t.project || "No project"}</span>
            </span>
          )}
          <span className="flex min-w-0 items-center gap-2">
            <Tip label={t.title} whenTruncated>
              <span className="truncate text-body font-medium">{t.title}</span>
            </Tip>
            {ember && (
              <span className="row-team ml-auto flex shrink-0 items-center gap-1 text-caption-sm">
                <Workflow className="size-3" />
                {s.working + s.waiting + s.paused}
              </span>
            )}
          </span>
          {ember || s.needs > 0 ? (
            <span className="flex min-w-0 items-center gap-1.5 truncate text-caption-sm">
              {s.needs > 0 && (
                <span className="flex items-center gap-1 text-cf-warning-text">
                  <span className="dot" />
                  {s.reviews
                    ? count(s.needs, s.decisions ? "item" : "review")
                    : s.waiting
                      ? s.waiting + " waiting"
                      : count(s.needs, "decision")}
                </span>
              )}
              {s.needs > 0 && s.working > 0 && "·"}
              {s.working > 0 ? (
                <span className="inline-flex items-center gap-1">
                  <StatusCircle tone="working" className="size-3" />
                  {s.working} working
                </span>
              ) : (
                !s.needs && (s.paused ? s.paused + " paused" : owned(m, t.id).length ? "Up to date" : "Ready")
              )}
            </span>
          ) : (
            t.branch && (
              <span className="flex items-center gap-1 truncate text-caption-sm">
                <GitBranch className="size-3" />
                {t.branch}
              </span>
            )
          )}
        </button>
        <Menu label={"Actions for " + t.title} options={options} className="row-more" />
      </div>
    </RightClick>
  );
}
export function LegacySidebar() {
  const { model: m } = useDemo();
  const flame = useFlameState();
  const others = regular(m).filter((t) => t.id !== "resident");
  return (
    <aside className="sidebar old">
      <div className="side-actions">
        <Button size="sm" variant="ghost" onClick={() => sheet("new")}>
          <Plus />
          New thread
        </Button>
        <Button size="sm" variant="ghost" onClick={() => sheet("palette")}>
          <Search />
          Find threads
        </Button>
      </div>
      <div className="cf-ember-row picked mt-2 flex h-12.5 items-center gap-2.5 rounded-md px-2">
        <EmberPlace name="row" size="row" state={flame} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <EmberLine threadId="resident" pinned />
        </span>
      </div>
      <div className="section-label text-caption">
        Active<span>{others.length}</span>
      </div>
      <nav className="side-rows">
        {others.map((t) => (
          <button
            key={t.id}
            className="grid w-full gap-1 rounded-md px-2 py-2 text-left hover:bg-cf-control-hover"
            onClick={() => open(t.id)}
          >
            <span className="meta text-cf-text-muted">
              <FolderGit2 />
              {t.project}
            </span>
            <span className="truncate text-body">{t.title}</span>
            <span className="meta text-cf-text-muted">
              <GitBranch />
              {t.branch}
            </span>
          </button>
        ))}
      </nav>
      <span className="p-2 text-caption-sm">Before Forge · Sample data</span>
    </aside>
  );
}
export function Sidebar() {
  const { model: m, page, drawer, collapsed, folded } = useDemo();
  const flame = useFlameState();
  const countRef = useRef<HTMLSpanElement>(null);
  const [hide, setHide] = useState(false);
  const e = active(m);
  const s = stats(m);
  const rows = regular(m);
  const f = m.threads.filter((t) => t.focus && !t.focus.handed);
  const rail = collapsed && !drawer;
  const narrow = useSyncExternalStore(watchWidth, small);
  useEffect(() => {
    const selected = document.querySelector(".sidebar-item.picked");
    selected?.scrollIntoView({ block: "nearest" });
  }, [page, folded, drawer, narrow]);
  if (narrow && !drawer) return null;
  return (
    <>
      {drawer && <button className="drawer-shade" aria-label="Close sidebar" onClick={() => set({ drawer: false })} />}
      <aside className={cn("sidebar", rail && "rail", drawer && "expanded")} aria-label="Threads">
        <div className="side-actions">
          <Button variant="ghost" size="sm" onClick={() => sheet("new")} aria-label="New thread">
            <Plus />
            <span>New thread</span>
            <kbd>⌘N</kbd>
          </Button>
          <Button variant="ghost" size="sm" onClick={() => sheet("palette")} aria-label="Find threads">
            <Search />
            <span>Find threads</span>
            <kbd>⌘K</kbd>
          </Button>
        </div>
        <div className="forge-title" {...dropZone()}>
          <Tip label="Open the Forge board">
            <button className="forge-home" aria-label="Forge board" onClick={() => go("work")}>
              <EmberPlace name={rail ? "rail" : "row"} size={rail ? "rail" : "row"} state={flame} count={countRef} />
              <span className="forge-name">Forge</span>
            </button>
          </Tip>
          <span ref={countRef} className="forge-count text-caption-sm">
            {e.length}
          </span>
          <IconButton label="New Ember" icon={Plus} onClick={() => sheet("newEmber")} />
          <IconButton
            label={folded ? "Expand Forge" : "Collapse Forge"}
            icon={folded ? ChevronRight : ChevronDown}
            onClick={() => set({ folded: !folded })}
          />
        </div>
        <button
          className={cn("needs-row", page.view === "needs" && !page.id && "picked")}
          onClick={() => go("needs")}
          aria-label={"Needs you, " + s.needs}
        >
          <Inbox className={cn("size-4", s.needs > 0 && "text-cf-warning-text")} />
          <span>Needs you</span>
          {s.needs > 0 && <strong className="count">{s.needs}</strong>}
        </button>
        <nav
          className="side-rows"
          onKeyDown={(event) => {
            if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
            const a = [...event.currentTarget.querySelectorAll<HTMLElement>(".row-hit")];
            const index = a.indexOf(document.activeElement as HTMLElement);
            if (index === -1) return;
            event.preventDefault();
            a[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
          }}
        >
          {!folded && e.map((t) => <Row key={t.id} m={m} t={t} page={page} />)}
          {!folded && !e.length && (
            <Button variant="outline" size="sm" className="m-1" onClick={() => sheet("newEmber")}>
              <Plus />
              New Ember
            </Button>
          )}
          {f.length > 0 && (
            <div className="section-label text-caption">
              In focus<span>{f.length}</span>
            </div>
          )}
          {f.map((t) => (
            <Row key={t.id} m={m} t={t} page={page} />
          ))}
          <button className="section-label text-caption" onClick={() => setHide(!hide)}>
            Active
            <span>
              {rows.length}
              {hide ? <ChevronRight /> : <ChevronDown />}
            </span>
          </button>
          {!hide && rows.map((t) => <Row key={t.id} m={m} t={t} page={page} />)}
        </nav>
        <div className="side-bottom">
          <button className="section-label text-caption" onClick={() => go("settled")}>
            Settled
            <span>
              {m.threads.filter((t) => t.settled).length}
              <ChevronRight />
            </span>
          </button>
          <div className="flex items-center gap-1 text-caption-sm">
            <span className="mock-mark">
              <span className="dot text-cf-success" /> Sample data
            </span>
            <IconButton label="Commands" icon={CommandIcon} onClick={() => sheet("palette")} />
            <IconButton label="How to use the demo" icon={CircleHelp} onClick={() => sheet("about")} />
          </div>
        </div>
      </aside>
    </>
  );
}

export function FireHeader({ t, legacy = false }: { t: Thread; legacy?: boolean }) {
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const flame = useFlameState();
  const m = useDemo((s) => s.model);
  const s = stats(m, t.id);
  return (
    <PaneHeader className="cf-ember-header relative justify-between px-3" style={{ height: "var(--ember-head, 82px)" }} data-state={flame}>
      <span className="absolute left-1/2 -translate-x-1/2">
        <span className="cf-ember-landing">
          <EmberPlace id="work-header" name="header" size="pane" state={flame} />
        </span>
      </span>
      <div ref={left} className="header-group">
        {!legacy && (
          <Button size="sm" variant="ghost" className="shorten" aria-label="Notebook" onClick={() => go("notebook", t.id)}>
            <BookOpen />
            <span>Notebook</span>
          </Button>
        )}
      </div>
      <HeaderSparks place="work-header" left={left} right={right} threadId={t.id} />
      <div ref={right} className="header-group">
        {!legacy && (
          <Button size="sm" variant="ghost" className="shorten" aria-label="Open board" onClick={() => go("work", t.id)}>
            <ClipboardList />
            <span>Board</span>
          </Button>
        )}
        {s.needs > 0 && !legacy && (
          <button className="count" onClick={() => go("needs", t.id)} aria-label="Open pending decisions">
            {s.needs}
          </button>
        )}
      </div>
    </PaneHeader>
  );
}
export function Palette() {
  const { model: m, page } = useDemo();
  const here = m.threads.find((t) => t.id === page.id);
  const ops = here ? threadActions(m, here) : [];
  return (
    <Command>
      <CommandInput placeholder="Find a thread or command…" />
      <CommandList className="max-h-96">
        <CommandEmpty>No matching threads or commands.</CommandEmpty>
        <CommandGroup heading="Commands">
          {ops.map(
            (o) =>
              o && (
                <CommandItem key={o.label} onSelect={o.run}>
                  <o.icon />
                  {o.label}
                </CommandItem>
              ),
          )}
          <CommandItem onSelect={() => sheet("newEmber")}>
            <Plus />
            New Ember
          </CommandItem>
          <CommandItem onSelect={() => go("needs")}>
            <Inbox />
            Needs you
          </CommandItem>
          <CommandItem onSelect={() => go("work")}>
            <Boxes />
            Forge board
          </CommandItem>
          <CommandItem onSelect={() => go("design")}>
            <BookOpen />
            Design decisions
          </CommandItem>
        </CommandGroup>
        <CommandGroup heading="Threads">
          {m.threads.map((t) => (
            <CommandItem key={t.id} value={t.title + " " + t.id} onSelect={() => open(t.id)}>
              {t.role === "ember" ? <Workflow /> : <MessageSquare />}
              {t.title}
              <span className="ml-auto text-caption-sm">{t.settled ? "Settled" : assigned(m, t.id) ? "Worker" : t.role}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

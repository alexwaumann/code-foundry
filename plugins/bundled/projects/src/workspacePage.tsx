import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { VirtualList, view } from "@cf/view";
import { Button, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Popover, PopoverContent, PopoverTrigger, Tip, cn } from "@cf/ui";
import { Check, ChevronDown, ChevronRight, FileText, Folder, FolderPlus, Layers, MapPin, Sparkles, Unlink } from "@cf/icons";
import { copyWithToast, openThread, run } from "./actions.js";
import { CopyPath, DetailButton, DetailRow, KindIcon, MetaDot, NameEditor, Pill, RowAction, SectionHeader, StatusDot, TitleBlock, WorkspaceIcon } from "./bits.js";
import { useProjects, useThreadList, useWorkspaces, useWorktrees } from "./data.js";
import { checkoutOpenIn, workspaceMenu, workspaceOpenIn } from "./entries.js";
import { OpenInSplit, Overflow, type Entry } from "./menus.js";
import {
  COMPACT_BELOW, WORKSPACE_PRIMARY, hasChanges, instructionsName, instructionsPrompt, instructionsThread, isWorking, memberCaption, memberCheckoutPath,
  projectKind, threadChangesCell, threadPlace, tildify, workspaceContents, workspaceFolder, workspaceHasTerminal, workspaceNameError, workspaceThreads,
  type Project, type Thread, type Workspace, type Worktree,
} from "./model.js";
import { NavProvider, NavRow, useCursorKey, useNav } from "./nav.js";
import { Crumb, Page, useGo, useGoneToIndex, useTakesFocus, useWidth } from "./page.js";
import { PagePicker } from "./picker.js";
import { closeAdding, endRename, openAdding, useAdding, useRenaming, workspaceKey } from "./state.js";

const memberKey = (ws: string, project: string) => `wm:${ws}:${project}`;
const threadKey = (ws: string, thread: string) => `wt:${ws}:${thread}`;

/** Member ids by project name, case ignored (an unregistered one by its id), id as the tiebreak. */
function byName(ids: readonly string[], projects: ReadonlyMap<string, Project>): string[] {
  const name = (id: string) => projects.get(id)?.name ?? id;
  return [...ids].sort((a, b) => name(a).toLowerCase().localeCompare(name(b).toLowerCase()) || a.localeCompare(b));
}

/** The mark on where new threads in the workspace start (its default primary). */
function StartsHere() {
  return (
    <Pill tone="info" small>
      <MapPin aria-hidden />
      starts here
    </Pill>
  );
}

/** A row's hover action: a small ghost button with its label. */
function HoverAction({ label, icon, onClick, destructive }: { label: string; icon: ReactNode; onClick: () => void; destructive?: boolean }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      tabIndex={-1}
      className={cn("hover-action font-normal text-cf-text-secondary hover:text-cf-text", destructive && "destructive")}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {icon}
      {label}
    </Button>
  );
}

/** A row's trailing actions: hidden at rest, shown on hover or with the keyboard cursor on the row. */
function RowActions({ children }: { children: ReactNode }) {
  return <span className="row-actions ml-auto flex shrink-0 items-center gap-1">{children}</span>;
}

const ROW = "member-row flex h-full items-center gap-2.5 border-cf-divider text-body";

const setPrimary = (ws: string, primary: string) => void run(view.invoke("workspace.edit", { workspace: ws, primary }));

/**
 * The workspace's own folder as where new threads can start: a rooted workspace's root, always; a
 * workspace without one only while its folder is the default. Not a keyboard row.
 */
function FolderRow({ ws }: { ws: Workspace }) {
  const isDefault = ws.defaultPrimary === WORKSPACE_PRIMARY;
  if (!ws.rootPath && !isDefault) return null;
  const root = ws.rootPath;
  return (
    <div className={cn(ROW, "h-11")}>
      <Folder className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
      <span className="shrink-0 font-medium">Workspace folder</span>
      {isDefault && <StartsHere />}
      {root ? (
        // The "missing" mark is inside the trigger: hovering it says what to do.
        <Tip label={ws.rootMissing ? `${root} is missing (moved or renamed?). Set the workspace's root to its new place.` : root} whenTruncated={!ws.rootMissing}>
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="min-w-0 truncate text-caption text-cf-text-muted">{tildify(root)}</span>
            {ws.rootMissing && <span className="shrink-0 text-caption text-cf-error-text">missing</span>}
          </span>
        </Tip>
      ) : (
        <span className="min-w-0 truncate text-caption text-cf-text-muted">kept by the app</span>
      )}
      {!isDefault && (
        <RowActions>
          <HoverAction label="Start here" icon={<MapPin />} onClick={() => setPrimary(ws.id, WORKSPACE_PRIMARY)} />
        </RowActions>
      )}
    </div>
  );
}

/** One member: kind, name, "starts here" on the default, its caption; hover Start here and Remove. It opens nothing. */
function MemberRow({ ws, id, p, first }: { ws: Workspace; id: string; p: Project | undefined; first: boolean }) {
  const isDefault = ws.defaultPrimary === id;
  return (
    <NavRow navKey={memberKey(ws.id, id)} className={cn(ROW, "h-11", !first && "border-t")}>
      <span className="flex h-full min-w-0 flex-1 items-center gap-2.5">
        <KindIcon kind={p ? projectKind(p).kind : "git"} />
        <span className="min-w-0 shrink truncate font-medium">{p?.name ?? id}</span>
        {isDefault && <StartsHere />}
        {p ? <span className="min-w-0 truncate text-caption text-cf-text-muted">{memberCaption(p)}</span> : <span className="shrink-0 text-caption text-cf-warning-text">not registered</span>}
        <RowActions>
          {!isDefault && <HoverAction label="Start here" icon={<MapPin />} onClick={() => setPrimary(ws.id, id)} />}
          <HoverAction label="Remove" icon={<Unlink />} destructive onClick={() => void run(view.invoke("workspace.edit", { workspace: ws.id, removeProject: id }))} />
        </RowActions>
      </span>
    </NavRow>
  );
}

/**
 * Add project: the projects that are not members yet, filtered as typed. Its list is open while the
 * pages' state says so, so that a menu's Add project opens it.
 */
function AddMember({ ws, projects }: { ws: Workspace; projects: readonly Project[] }) {
  const open = useAdding(ws.id);
  const [adding, setAdding] = useState<string | null>(null);
  const addable = useMemo(() => {
    const inWs = new Set(ws.projectIds);
    return projects.filter((p) => !inWs.has(p.id)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }, [projects, ws.projectIds]);
  const text = adding ? `Adding ${adding}…` : "Add project";
  return (
    <Popover open={open} onOpenChange={(o) => (o ? openAdding(ws.id) : closeAdding())}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="xs" disabled={adding !== null} aria-label={`Add project: ${text}`} className="picker-trigger min-w-0 shrink font-normal text-cf-text-secondary hover:text-cf-text">
          <FolderPlus aria-hidden />
          <span className="truncate">{text}</span>
          <ChevronDown aria-hidden className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="add-member flex flex-col p-0">
        <Command>
          <CommandInput placeholder="Filter projects…" />
          <CommandList>
            {addable.length > 0 && <CommandEmpty>No match.</CommandEmpty>}
            <CommandGroup heading="Add a project">
              {addable.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.id}
                  keywords={[p.name]}
                  onSelect={() => {
                    closeAdding();
                    setAdding(p.name);
                    void run(view.invoke("workspace.edit", { workspace: ws.id, addProject: p.id })).finally(() => setAdding(null));
                  }}
                >
                  <Check aria-hidden className="invisible size-3.5" />
                  <span className="truncate">{p.name}</span>
                </CommandItem>
              ))}
              {addable.length === 0 && <div className="px-2 py-1.5 text-caption" role="status"><p className="text-caption">Every project is in it.</p></div>}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** The Projects card: the workspace's folder (when rooted, or where threads start), its projects by name, Add project. */
function Members({ ws, members, projects }: { ws: Workspace; members: readonly string[]; projects: { list?: Project[]; byId: ReadonlyMap<string, Project> } }) {
  const folderShown = Boolean(ws.rootPath) || ws.defaultPrimary === WORKSPACE_PRIMARY;
  return (
    <div>
      <SectionHeader label="Projects" count={members.length} detail="every thread checks these out together on one branch" right={<AddMember ws={ws} projects={projects.list ?? []} />} />
      <div className="overflow-hidden rounded-lg border bg-cf-surface">
        <FolderRow ws={ws} />
        {members.map((id, i) => <MemberRow key={id} ws={ws} id={id} p={projects.byId.get(id)} first={!folderShown && i === 0} />)}
        {members.length === 0 && !folderShown && <p className="px-3.5 py-3 text-body-sm text-cf-text-muted">No projects yet. Add project puts one in it.</p>}
      </div>
    </div>
  );
}

/** Branch | Thread | Runs in | Changes | hover actions; below RUNS_IN_BELOW of table Runs in drops. */
const TEMPLATE = "minmax(9rem,1.4fr) minmax(8rem,1fr) minmax(8rem,11rem) 9rem 3.5rem";
const TEMPLATE_NARROW = "minmax(9rem,1.4fr) minmax(8rem,1fr) 9rem 3.5rem";
const RUNS_IN_BELOW = 720;

/** A thread's member checkouts as worktree.list has them (one not made yet has none). */
function memberCheckouts(t: Thread, members: readonly string[], byPath: ReadonlyMap<string, Worktree>) {
  return members.flatMap((projectId) => {
    const path = memberCheckoutPath(t, projectId);
    const w = path ? byPath.get(path) : undefined;
    return w ? [{ projectId, path, status: w.status }] : [];
  });
}

function RunsIn({ t, projects }: { t: Thread; projects: ReadonlyMap<string, Project> }) {
  const place = threadPlace(t);
  const p = place?.kind === "checkout" ? projects.get(place.projectId) : undefined;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-body-sm text-cf-text-secondary">
      {place === null ? (
        <span className="text-cf-text-muted">—</span>
      ) : (
        <>
          {place.kind === "checkout" ? <KindIcon kind={p ? projectKind(p).kind : "git"} className="size-3.5" /> : <Layers className="size-3.5 shrink-0 text-cf-text-muted" aria-hidden />}
          <span className="min-w-0 truncate">{place.kind === "checkout" ? (p?.name ?? place.projectId) : "workspace folder"}</span>
        </>
      )}
    </span>
  );
}

/** Show changes in <project> for each member checkout that is not clean; Open in Finder and Copy path where the thread runs. */
function threadMenu(t: Thread, ws: Workspace, members: readonly string[], byPath: ReadonlyMap<string, Worktree>, projects: ReadonlyMap<string, Project>, terminal: boolean): Entry[] {
  const items: Entry[] = memberCheckouts(t, members, byPath)
    .filter((c) => c.status && hasChanges(c.status) && projects.get(c.projectId)?.git)
    .map((c) => ({ label: `Show changes in ${projects.get(c.projectId)?.name ?? c.projectId}`, onSelect: () => void run(view.invoke("diff.open", { project: c.projectId, worktree: c.path })) }));
  if (items.length > 0) items.push("separator");
  const place = threadPlace(t);
  if (place) items.push({ kind: "open-in", target: place.kind === "checkout" ? checkoutOpenIn(place.path) : workspaceOpenIn(ws.id, terminal) });
  items.push({ label: "Copy path", disabled: !t.worktreePath, onSelect: () => void copyWithToast(t.worktreePath, "Path") });
  return items;
}

function ThreadRow({ t, ws, members, byPath, projects, terminal, runsIn }: {
  t: Thread; ws: Workspace; members: readonly string[]; byPath: ReadonlyMap<string, Worktree>; projects: ReadonlyMap<string, Project>; terminal: boolean; runsIn: boolean;
}) {
  const changes = threadChangesCell(memberCheckouts(t, members, byPath).flatMap((c) => c.status ?? []));
  const quiet = changes === "" || changes === "clean";
  return (
    <NavRow navKey={threadKey(ws.id, t.id)} activateOnClick className="thread-row h-9 rounded-md">
      <span className="grid h-full items-center gap-3 px-2 text-body" style={{ gridTemplateColumns: runsIn ? TEMPLATE : TEMPLATE_NARROW }}>
        <span className="flex min-w-0 items-center gap-2">
          <StatusDot live={isWorking(t)} />
          <span className="min-w-0 truncate text-code">{t.branch || "—"}</span>
        </span>
        <span className="min-w-0 truncate text-body-sm text-cf-text-secondary">{t.name}</span>
        {runsIn && <RunsIn t={t} projects={projects} />}
        <span className={cn("truncate text-body-sm", quiet ? "text-cf-text-muted" : "text-cf-text-secondary")}>{changes || "—"}</span>
        <span className="row-actions flex items-center justify-end gap-1">
          <RowAction label="Open thread" onClick={() => openThread(t.id)}><ChevronRight /></RowAction>
          <Overflow label="More actions" entries={threadMenu(t, ws, members, byPath, projects, terminal)} />
        </span>
      </span>
    </NavRow>
  );
}

/** The Threads table: Branch | Thread | Runs in | Changes | hover Open thread and a menu. Archived ones are counted, not listed. */
function Threads({ ws, members, ids, caption, threads, projects, terminal }: {
  ws: Workspace; members: readonly string[]; ids: readonly string[]; caption: string; threads: ReadonlyMap<string, Thread>; projects: ReadonlyMap<string, Project>; terminal: boolean;
}) {
  const [ref, width] = useWidth();
  const runsIn = width >= RUNS_IN_BELOW;
  const worktrees = useWorktrees();
  const byPath = useMemo(() => new Map((worktrees ?? []).map((w) => [w.path, w])), [worktrees]);
  const cursor = useCursorKey();
  const byKey = useMemo(() => new Map(ids.map((id) => [threadKey(ws.id, id), id])), [ids, ws.id]);
  const keys = useMemo(() => [...byKey.keys()], [byKey]);
  return (
    <div>
      <SectionHeader label="Threads" detail={caption} />
      {ids.length === 0 ? (
        <p className="rounded-lg border bg-cf-surface px-3.5 py-3 text-body-sm text-cf-text-muted">No thread is working in this workspace. New thread starts one with every project checked out on one branch.</p>
      ) : (
        <div ref={ref} className="rounded-lg border">
          <div className="grid gap-3 border-b px-2 py-1 text-overline" style={{ gridTemplateColumns: runsIn ? TEMPLATE : TEMPLATE_NARROW }}>
            <span className="truncate">Branch</span>
            <span className="truncate">Thread</span>
            {runsIn && <span className="truncate">Runs in</span>}
            <span className="truncate">Changes</span>
            <span aria-hidden />
          </div>
          <div className="p-0.5">
            {/* A workspace can have hundreds: only the rows near the view are drawn; ⌘F finds in all. */}
            <VirtualList
              label="Threads"
              items={keys}
              estimateSize={36}
              {...(cursor !== null && byKey.has(cursor) ? { activeItem: cursor } : {})}
              getText={(key) => {
                const t = threads.get(byKey.get(key) ?? "");
                return t ? [t.branch, t.name].join(" ") : "";
              }}
              renderItem={(key) => {
                const t = threads.get(byKey.get(key) ?? "");
                return t && <ThreadRow t={t} ws={ws} members={members} byPath={byPath} projects={projects} terminal={terminal} runsIn={runsIn} />;
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** Per workspace, the thread the last Edit instructions press sent to or started. */
const lastEdit = new Map<string, string>();

const live = (t: Thread) => t.status === "busy" || t.state === "starting";

/**
 * Edit instructions: steers the user's thread already in the workspace's folder and shows it, else
 * starts one there (in the members' own checkouts: it edits instructions, not code) with the file as
 * context. While the thread the last press reached is still live, a press only shows it.
 */
async function editInstructions(ws: Workspace, threads: readonly Thread[]): Promise<void> {
  const target = instructionsThread(threads, ws);
  const last = lastEdit.get(ws.id) ?? "";
  const lastThread = last ? threads.find((t) => t.id === last) : undefined;
  if (target === null && last && (!lastThread || live(lastThread))) return void run(view.invoke("thread.open", { thread: last, focus: true }));
  if (target !== null && target.id === last && live(target)) return void run(view.invoke("thread.open", { thread: last, focus: true }));
  const prompt = instructionsPrompt(ws);
  if (target !== null) {
    if ((await run(view.invoke("thread.send", { thread: target.id, text: prompt }))) === null) return;
    lastEdit.set(ws.id, target.id);
    void run(view.invoke("thread.open", { thread: target.id, focus: true }));
    return;
  }
  const made = await run(view.invoke("thread.new", { workspace: ws.id, project: WORKSPACE_PRIMARY, newWorktree: false, prompt }));
  if (made) lastEdit.set(ws.id, made.thread.id);
}

/** Instructions and skills: what every thread in the workspace gets, in Details' grammar. */
function Contents({ ws, threads, terminal, compact }: { ws: Workspace; threads: readonly Thread[] | undefined; terminal: boolean; compact: boolean }) {
  const [busy, setBusy] = useState(false);
  // Until thread.list has answered, the thread already in the folder is unknown: a press then
  // would start a second one beside it, so the button waits.
  const reach = threads ? instructionsThread(threads, ws) : null;
  const reachText = !threads ? "Waiting for the list of threads" : reach ? `Sends to ${reach.name}` : "Starts a thread";
  const file = ws.instructions;
  const dir = workspaceFolder(ws);
  return (
    <div>
      <SectionHeader label="Instructions and skills" detail="added to every thread in this workspace" />
      <div className="rounded-lg border bg-cf-surface">
        <DetailRow
          icon={<FileText aria-hidden />}
          label={instructionsName(file) || "CLAUDE.md"}
          value={file ? tildify(file) : "None yet"}
          {...(file ? { full: file } : {})}
          right={
            <>
              {file && <DetailButton onClick={() => void run(view.invoke("file.open", { path: file }))}>View</DetailButton>}
              <Tip label={reachText}>
                <span className="inline-flex">
                  <DetailButton busy={busy || !threads} onClick={() => {
                    if (!threads) return;
                    setBusy(true);
                    void editInstructions(ws, threads).finally(() => setBusy(false));
                  }}>
                    {busy ? (reach ? "Sending…" : "Starting…") : file ? "Edit instructions" : "Write instructions"}
                  </DetailButton>
                </span>
              </Tip>
            </>
          }
        />
        <DetailRow
          icon={<Sparkles aria-hidden />}
          label="Skills"
          value={ws.skills.length === 0 ? "None yet" : ws.skills.join(", ")}
          right={<DetailButton onClick={() => void run(view.invoke("settings.open", { page: "skills" }))}>Browse marketplace</DetailButton>}
        />
        <DetailRow
          icon={<Folder aria-hidden />}
          label="Folder"
          value={tildify(dir)}
          full={dir}
          detail={ws.rootPath ? "its root" : "kept by the app"}
          right={<>{dir && <CopyPath path={dir} />}<OpenInSplit target={workspaceOpenIn(ws.id, terminal)} compact={compact} /></>}
        />
      </div>
    </div>
  );
}

/**
 * A workspace's page: the header (crumb, picker or the name editor), its title block ("N projects ·
 * contents" and its ⋯), Projects, Threads, and Instructions and skills. ↑/↓ walk the member rows
 * (which open nothing) and the thread rows (Enter opens the thread).
 */
export function WorkspacePage({ id }: { id: string }) {
  const go = useGo();
  const workspaces = useWorkspaces();
  const projects = useProjects();
  const ws = workspaces.byId.get(id);
  const threadList = useThreadList();
  const all = useMemo(() => threadList ?? [], [threadList]);
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t])), [all]);
  useGoneToIndex(workspaces.list !== undefined, ws !== undefined);
  const key = workspaceKey(id);
  const renaming = useRenaming(key);
  useEffect(() => () => endRename(key), [key]);

  const members = useMemo(() => (ws ? byName(ws.projectIds, projects.byId) : []), [ws, projects.byId]);
  const listed = useMemo(() => workspaceThreads(all, id), [all, id]);
  const navItems = useMemo(() => [
    ...members.map((p) => ({ key: memberKey(id, p) })),
    ...listed.ids.map((t) => ({ key: threadKey(id, t), activate: () => openThread(t) })),
  ], [id, members, listed.ids]);
  const nav = useNav(navItems);
  const root = useRef<HTMLDivElement>(null);
  const [content, width] = useWidth();
  const compact = width < COMPACT_BELOW;
  useTakesFocus(root);
  const terminal = ws ? workspaceHasTerminal(ws, projects.byId) : false;
  const name = ws?.name ?? id;

  const header = renaming && ws ? (
    <>
      <Crumb />
      <span className="flex min-w-0 shrink-0 items-center gap-2 px-1">
        <WorkspaceIcon />
        <NameEditor
          name={ws.name}
          label="Workspace name"
          validate={(v) => workspaceNameError(v, (workspaces.list ?? []).filter((o) => o.id !== id).map((o) => o.name))}
          onRename={(v) => void run(view.invoke("workspace.rename", { workspace: id, name: v.trim() }))}
          onDone={() => endRename(key)}
        />
      </span>
    </>
  ) : (
    <>
      <Crumb />
      <PagePicker icon={<WorkspaceIcon />} name={name} workspace={id} />
    </>
  );

  return (
    <Page pageKey={`workspace:${id}`} label={name} header={header} contentRef={content}>
      <NavProvider value={nav.ctx}>
        <div
          ref={root}
          tabIndex={0}
          role="listbox"
          aria-label={`${name} workspace`}
          aria-activedescendant={nav.activeDescendant}
          className="column flex flex-col gap-6"
          data-focus-root
          onKeyDown={nav.onKeyDown}
        >
          {ws && (
            <>
              <TitleBlock
                icon={<WorkspaceIcon />}
                name={ws.name}
                meta={
                  <>
                    <span className="shrink-0">{members.length} {members.length === 1 ? "project" : "projects"}</span>
                    {workspaceContents(ws) && (
                      <>
                        <MetaDot />
                        <span className="min-w-0 truncate">{workspaceContents(ws)}</span>
                      </>
                    )}
                  </>
                }
                right={<Overflow label="More workspace actions" size="md" entries={workspaceMenu(id, terminal, go)} />}
              />
              <Members ws={ws} members={members} projects={projects} />
              <Threads ws={ws} members={members} ids={listed.ids} caption={listed.caption} threads={byId} projects={projects.byId} terminal={terminal} />
              <Contents ws={ws} threads={threadList} terminal={terminal} compact={compact} />
            </>
          )}
        </div>
      </NavProvider>
    </Page>
  );
}

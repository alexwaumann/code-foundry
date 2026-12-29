import { useMemo } from "react";
import { Button, Tip, cn } from "@cf/ui";
import { VirtualList, view } from "@cf/view";
import { ArrowDown, ArrowUp, Broom, Bug, Check, FileDiff, FlaskConical, FolderRoot, Hammer, Layers, ListChecks, Play, Split, Trash2, Wrench } from "@cf/icons";
import { copyWithToast, newTerminalIn, newThreadIn, openThread, removeWorktree, run, runAsked, showChanges, cleanup } from "./actions.js";
import { ChecksBadge, Pill, PrStateIcon, RowAction, SectionHeader, StatusDot, useNow, type PillTone } from "./bits.js";
import { useBranchPr, type Action, type BranchPr } from "./data.js";
import { checkoutOpenIn } from "./entries.js";
import { GearItem, SubSeparator } from "./gear.js";
import { MenuItem, RowMenu, type Entry } from "./menus.js";
import {
  BADGE_WORD, badge, changesCell, checkoutColumns, checkoutThreads, hasChanges, holdsWork, lastArchivedOn, leftoverReason, onCheckout, removeCleanLabel,
  syncState, terminalHolds, threadsCell, tildify,
  type Project, type SyncKind, type Terminal, type Thread, type Workspace, type Worktree,
} from "./model.js";
import { NavRow, useCursorKey, useNavCursor } from "./nav.js";
import { useWidth } from "./page.js";

/** A checkout's or a leftover's row key on its project's page. */
export const worktreeKey = (path: string) => `pw:${path}`;

export const ACTION_ICON = { play: Play, test: FlaskConical, lint: ListChecks, configure: Wrench, build: Hammer, debug: Bug } as const;

interface Column {
  label: string;
  track: string;
}

function tableColumns(c: ReturnType<typeof checkoutColumns>): Column[] {
  return [
    { label: "Branch", track: "minmax(0,1fr)" },
    c.threads && { label: "Threads", track: "9.5rem" },
    c.changes && { label: "Changes", track: "6.5rem" },
    c.sync && { label: "Sync", track: "7rem" },
    c.pr && { label: "Pull request", track: "7.5rem" },
  ].filter((x): x is Column => x !== false);
}

/** Open pull requests read green, drafts neutral, merged blue, closed red. */
function prTone(state: string, draft: boolean): PillTone {
  if (state === "merged") return "info";
  if (state === "closed") return "error";
  return draft ? "neutral" : "success";
}

function PrCell({ pr }: { pr: BranchPr | null }) {
  if (!pr) return <span className="text-body-sm text-cf-text-muted">—</span>;
  return (
    <Tip label={`#${String(pr.number)} ${pr.title}`}>
      <button type="button" tabIndex={-1} className="flex w-fit" onClick={() => void run(view.invoke("pr.open", { repo: pr.repo, number: pr.number }))}>
        <Pill tone={prTone(pr.state, pr.draft)} className="pr-pill">
          <PrStateIcon state={pr.state} draft={pr.draft} />#{pr.number}
          {pr.state === "open" && pr.checks && <ChecksBadge checks={pr.checks} compact />}
        </Pill>
      </button>
    </Tip>
  );
}

const SYNC_LOOK: Record<SyncKind, { tone: string; Icon: typeof Check | null }> = {
  none: { tone: "text-cf-text-muted", Icon: null },
  even: { tone: "text-cf-success-text", Icon: Check },
  ahead: { tone: "text-cf-info-text", Icon: ArrowUp },
  behind: { tone: "text-cf-warning-text", Icon: ArrowDown },
  diverged: { tone: "text-cf-warning-text", Icon: Split },
};

function SyncCell({ w }: { w: Worktree }) {
  if (!w.status) return <span />;
  const sync = syncState(w.status);
  const { tone, Icon } = SYNC_LOOK[sync.kind];
  return (
    <span className={cn("flex min-w-0 items-center gap-1 text-body-sm", tone)}>
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
      <span className="truncate">{sync.text}</span>
    </span>
  );
}

const SIGNAL = "size-3.5 shrink-0 text-cf-text-muted";

function MainSignal({ path }: { path: string }) {
  return (
    <Tip className="tip-wide" label={<><span className="font-medium">Main checkout</span><span className="text-cf-text-muted"> · the project folder, {tildify(path)}</span></>}>
      <FolderRoot className={SIGNAL} aria-label="Main checkout" />
    </Tip>
  );
}

/** A workspace checkout's signal; its card names the workspace, its projects and the threads on the checkout from it. */
function WorkspaceSignal({ ws, path, projects, threads }: { ws: Workspace | undefined; path: string; projects: ReadonlyMap<string, Project>; threads: readonly Thread[] }) {
  if (!ws) return null;
  const members = ws.projectIds.map((p) => projects.get(p)?.name ?? p);
  const on = threads.filter((t) => t.archivedAt === null && t.workspaceId === ws.id && onCheckout(t, path)).map((t) => t.name);
  return (
    <Tip
      className="tip-card"
      label={
        <span className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1.5 font-medium">
            <Layers className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{ws.name}</span>
          </span>
          <span className="text-cf-text-muted">Workspace · {members.join(", ")}</span>
          {on.length > 0 && <span className="text-cf-text-muted">{on.length === 1 ? "1 thread" : `${String(on.length)} threads`} · {on.join(", ")}</span>}
        </span>
      }
    >
      <Layers className={SIGNAL} aria-label={`Workspace ${ws.name}`} />
    </Tip>
  );
}

function ThreadsSub({ threads }: { threads: readonly Thread[] }) {
  return threads.map((t) => {
    const b = badge(t);
    return (
      <MenuItem key={t.id} onSelect={() => openThread(t.id)}>
        <StatusDot live={b === "busy"} />
        <span className="min-w-0 truncate">{t.name}</span>
        <span className={cn("ml-auto shrink-0 pl-4 text-caption text-cf-text-muted", b === "attention" && "text-cf-warning-text", b === "error" && "text-cf-error-text")}>{BADGE_WORD[b]}</span>
      </MenuItem>
    );
  });
}

/** Run action ›: each action runs in the checkout, its gear opens its editor; then Add action. */
function ActionsSub({ actions, project, path }: { actions: readonly Action[]; project: string; path: string }) {
  return (
    <>
      {actions.map((a) => {
        const Icon = ACTION_ICON[a.icon as keyof typeof ACTION_ICON] ?? Play;
        return <GearItem key={a.id} label={a.name} icon={<Icon aria-hidden />} onRun={() => void run(view.invoke("action.run", { action: a.id, worktree: path }))} onGear={() => void runAsked(view.invoke("action.edit", { action: a.id }, { ask: true }))} />;
      })}
      <SubSeparator />
      <MenuItem onSelect={() => void runAsked(view.invoke("action.add", { project }, { ask: true }))}>Add action</MenuItem>
    </>
  );
}

/** A checkout's menu: its threads, new thread and terminal here, what to look at, where it is, its actions, remove. */
function checkoutMenu(p: Project, w: Worktree, threads: readonly Thread[], pr: BranchPr | null, actions: readonly Action[]): Entry[] {
  const path = w.path;
  const open = threads.filter((t) => t.archivedAt === null && onCheckout(t, path));
  const items: Entry[] = [];
  const only = open.length === 1 ? open[0] : undefined;
  if (only) items.push({ label: `Open “${only.name}”`, onSelect: () => openThread(only.id) });
  else if (open.length > 1) items.push({ kind: "sub", label: "Open thread", children: <ThreadsSub threads={open} /> });
  items.push({ label: "New thread here", onSelect: () => newThreadIn(p.id, path) }, { label: "New terminal here", onSelect: () => newTerminalIn(path) });
  const look: Entry[] = [];
  if (w.status && hasChanges(w.status)) look.push({ label: "Show changes", onSelect: () => showChanges(p.id, path) });
  if (pr) look.push({ label: `Open pull request #${String(pr.number)}`, onSelect: () => void run(view.invoke("pr.open", { repo: pr.repo, number: pr.number })) });
  if (look.length > 0) items.push("separator", ...look);
  items.push("separator", { kind: "open-in", target: checkoutOpenIn(path) }, { label: "Copy path", onSelect: () => void copyWithToast(path, "Path") });
  if (w.branch) items.push({ label: "Copy branch name", onSelect: () => void copyWithToast(w.branch, "Branch name") });
  if (actions.length > 0) items.push({ kind: "sub", label: "Run action", children: <ActionsSub actions={actions} project={p.id} path={path} /> });
  if (!w.isMain) items.push("separator", { label: "Remove worktree", destructive: true, onSelect: () => removeWorktree(path) });
  return items;
}

function CheckoutRow({ p, w, threads, workspaces, projects, actions, columns, template }: {
  p: Project; w: Worktree; threads: readonly Thread[]; workspaces: ReadonlyMap<string, Workspace>; projects: ReadonlyMap<string, Project>;
  actions: readonly Action[]; columns: ReturnType<typeof checkoutColumns>; template: string;
}) {
  const setCursor = useNavCursor();
  const key = worktreeKey(w.path);
  const t = checkoutThreads(threads, w.path);
  // The default branch has none of its own; off GitHub there are none.
  const pr = useBranchPr(columns.pr && w.branch !== p.defaultBranch ? p.repo : "", w.branch);
  return (
    <RowMenu onOpen={() => setCursor(key)} entries={() => checkoutMenu(p, w, threads, pr, actions)}>
      <NavRow navKey={key} passive className="h-9 rounded-md">
        <span className="grid h-full items-center gap-3 px-2 text-body" style={{ gridTemplateColumns: template }}>
          <span className="flex min-w-0 items-center gap-2">
            <StatusDot live={t.working > 0} />
            <span className="min-w-0 truncate text-code">{w.branch || w.path.slice(w.path.lastIndexOf("/") + 1)}</span>
            {w.isMain && <MainSignal path={w.path} />}
            {t.workspaceId && <WorkspaceSignal ws={workspaces.get(t.workspaceId)} path={w.path} projects={projects} threads={threads} />}
          </span>
          {columns.threads && <span className="truncate text-body-sm text-cf-text-secondary">{threadsCell(t.working, t.idle)}</span>}
          {columns.changes && <span className="truncate text-body-sm text-cf-text-secondary">{w.status ? changesCell(w.status) : ""}</span>}
          {columns.sync && <SyncCell w={w} />}
          {columns.pr && <span className="flex min-w-0 items-center"><PrCell pr={pr} /></span>}
        </span>
      </NavRow>
    </RowMenu>
  );
}

/**
 * Main and the checkouts a thread is on: Branch | Threads | Changes | Sync | Pull request, the
 * columns dropping by the table's own width. A row has no click: its right-click menu holds what it
 * does.
 */
export function CheckoutsTable(props: { p: Project; rows: readonly Worktree[]; threads: readonly Thread[]; workspaces: ReadonlyMap<string, Workspace>; projects: ReadonlyMap<string, Project>; actions: readonly Action[] }) {
  const [ref, width] = useWidth();
  const columns = checkoutColumns(width, { remote: props.p.remotes.length > 0, github: props.p.repo !== "" });
  const cols = tableColumns(columns);
  const template = cols.map((c) => c.track).join(" ");
  const cursor = useCursorKey();
  const byKey = useMemo(() => new Map(props.rows.map((w) => [worktreeKey(w.path), w])), [props.rows]);
  const keys = useMemo(() => [...byKey.keys()], [byKey]);
  return (
    <div ref={ref} className="rounded-lg border">
      <div className="grid gap-3 border-b px-2 py-1 text-overline" style={{ gridTemplateColumns: template }}>
        {cols.map((c) => <span key={c.label} className="truncate">{c.label}</span>)}
      </div>
      <div className="p-0.5">
        {/* A project can have hundreds: only the rows near the view are drawn; ⌘F finds in all. */}
        <VirtualList
          label="Checkouts"
          items={keys}
          estimateSize={36}
          {...(cursor !== null && byKey.has(cursor) ? { activeItem: cursor } : {})}
          getText={(key) => {
            const w = byKey.get(key);
            if (!w) return "";
            const t = checkoutThreads(props.threads, w.path);
            return [w.branch || w.path, threadsCell(t.working, t.idle), w.status ? changesCell(w.status) : "", w.status ? syncState(w.status).text : ""].join(" ");
          }}
          renderItem={(key) => {
            const w = byKey.get(key);
            return w && <CheckoutRow {...props} w={w} columns={columns} template={template} />;
          }}
        />
      </div>
    </div>
  );
}

/**
 * The leftovers' one set of columns, shared by the header and every row (each a subgrid of it):
 * Branch as wide as the longest branch, Why it stayed the rest, the two 24px icon slots. The floors
 * give way as a share of the table below about 23rem, so the narrowest pane never overflows.
 */
const LEFTOVER_TEMPLATE = "minmax(min(6rem,25%),max-content) minmax(min(10rem,35%),1fr) 3.25rem";

function leftoverMenu(p: Project, w: Worktree, archived: Thread | null): Entry[] {
  const path = w.path;
  const items: Entry[] = [];
  // Opened, not unarchived: a global page may not archive or unarchive a thread (thread.archive
  // needs the thread's own tab). The thread's tab offers Unarchive.
  if (archived) items.push({ label: `Open “${archived.name}”`, onSelect: () => openThread(archived.id) });
  items.push({ label: "New thread here", onSelect: () => newThreadIn(p.id, path) }, { label: "New terminal here", onSelect: () => newTerminalIn(path) });
  if (holdsWork(w)) items.push("separator", { label: "Show changes", onSelect: () => showChanges(p.id, path) });
  items.push("separator", { kind: "open-in", target: checkoutOpenIn(path) }, { label: "Copy path", onSelect: () => void copyWithToast(path, "Path") });
  if (w.branch) items.push({ label: "Copy branch name", onSelect: () => void copyWithToast(w.branch, "Branch name") });
  items.push("separator", { label: "Remove worktree", destructive: true, onSelect: () => removeWorktree(path) });
  return items;
}

function LeftoverRow({ p, w, threads, terminals }: { p: Project; w: Worktree; threads: readonly Thread[]; terminals: readonly Terminal[] }) {
  const setCursor = useNavCursor();
  const now = useNow(60_000);
  const key = worktreeKey(w.path);
  const work = holdsWork(w);
  const archived = lastArchivedOn(threads, w.path);
  const reason = leftoverReason(w, { defaultBranch: p.defaultBranch, archivedAt: archived?.archivedAt ?? null, terminal: terminalHolds(terminals, w.path), now });
  return (
    <RowMenu onOpen={() => setCursor(key)} entries={() => leftoverMenu(p, w, archived)} className="subgrid">
      <NavRow navKey={key} passive className="subgrid h-9 rounded-md">
        <span className="subgrid h-full items-center px-2 text-body">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn("size-1.5 shrink-0 rounded-full", work ? "bg-cf-warning" : "bg-cf-border-strong")} aria-hidden />
            <span className="min-w-0 truncate text-code">{w.branch || w.path.slice(w.path.lastIndexOf("/") + 1)}</span>
          </span>
          <Tip label={reason} whenTruncated align="start">
            <span className="min-w-0 truncate text-body-sm text-cf-text-secondary">{reason}</span>
          </Tip>
          <span className="flex items-center justify-end gap-1">
            {work ? <RowAction label="Show diff" onClick={() => showChanges(p.id, w.path)}><FileDiff /></RowAction> : <span className="size-6 shrink-0" aria-hidden />}
            <RowAction label="Remove worktree" destructive onClick={() => removeWorktree(w.path)}><Trash2 /></RowAction>
          </span>
        </span>
      </NavRow>
    </RowMenu>
  );
}

/** "Worktrees without threads": every other worktree, why it stayed, Show diff and Remove; the clean ones at once. */
export function Leftovers({ p, rows, clean, threads, terminals }: { p: Project; rows: readonly Worktree[]; clean: number; threads: readonly Thread[]; terminals: readonly Terminal[] }) {
  return (
    <div>
      <SectionHeader
        label="Worktrees without threads"
        count={rows.length}
        right={clean > 0 ? <Button type="button" variant="ghost" size="sm" className="h-6 text-cf-text-secondary" onClick={() => void cleanup(p.id, true)}><Broom />{removeCleanLabel(clean)}</Button> : undefined}
      />
      {rows.length === 0 ? (
        <p className="rounded-lg border px-3 py-2 text-body-sm text-cf-text-muted">Nothing kept. Every worktree here has a thread.</p>
      ) : (
        <div className="grid gap-x-3 rounded-lg border" style={{ gridTemplateColumns: LEFTOVER_TEMPLATE }}>
          <div className="subgrid border-b px-2 py-1 text-overline">
            <span className="truncate">Branch</span>
            <span className="truncate">Why it stayed</span>
            <span aria-hidden />
          </div>
          <div className="subgrid p-0.5">
            {rows.map((w) => <LeftoverRow key={w.path} p={p} w={w} threads={threads} terminals={terminals} />)}
          </div>
        </div>
      )}
    </div>
  );
}

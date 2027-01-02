import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Input, Kbd, Tip, cn } from "@cf/ui";
import { Broom, FolderOpen, FolderPlus, Folders, GitPullRequest, Layers, Search } from "@cf/icons";
import { view } from "@cf/view";
import { initGit, publish, run, runAsked } from "./actions.js";
import { AgeText, Checks, ChecksBadge, GithubMark, HeaderButton, KindIcon, NameEditor, Pill, SectionHeader, StatusDot, WorkspaceIcon } from "./bits.js";
import { useProjects, useThreadList, useWorktrees, useWorkspaces } from "./data.js";
import { projectMenu, workspaceMenu } from "./entries.js";
import { RowMenu } from "./menus.js";
import {
  cleanable, filterIndex, folderProblem, indexColumns, nextStep, nameHint, prCountLabel, projectActivity, projectKind, projectNameError, projectSentence, tidyLabel, tildify,
  workspaceActivity, workspaceContents, workspaceHasTerminal, workspaceNameError, workspaceSentence, workspaceWorkingBranches,
  type Project, type Thread, type Workspace, type Worktree,
} from "./model.js";
import { NavProvider, NavRow, useNav, useNavCursor } from "./nav.js";
import { Page, useGo, useTakesFocus, useWidth } from "./page.js";
import { addProject, useOrder } from "./picker.js";
import { usePrefetch } from "./prefetch.js";
import { endRename, projectKey, useRenaming, workspaceKey } from "./state.js";

interface Column {
  label: string;
  track: string;
  right?: boolean;
}

// Flexible tracks with a floor; the two tables share them, so that their columns line up.
const TRACK = { name: "minmax(7rem,1.2fr)", activity: "minmax(8rem,1.4fr)", third: "minmax(9rem,1fr)", fourth: "minmax(9rem,1.2fr)", updated: "4.5rem" };

type Columns = ReturnType<typeof indexColumns>;

function projectColumns(c: Columns): Column[] {
  return [
    { label: "Project", track: TRACK.name },
    c.activity && { label: "Activity", track: TRACK.activity },
    c.branch && { label: "Default branch", track: TRACK.third },
    { label: "Needs a look", track: TRACK.fourth },
    c.updated && { label: "Updated", track: TRACK.updated, right: true },
  ].filter((x): x is Column => x !== false);
}

function workspaceColumns(c: Columns): Column[] {
  return [
    { label: "Workspace", track: TRACK.name },
    c.activity && { label: "Activity", track: TRACK.activity },
    { label: "Projects", track: TRACK.third },
    c.branch && { label: "Contents", track: TRACK.fourth },
    c.updated && { label: "Updated", track: TRACK.updated, right: true },
  ].filter((x): x is Column => x !== false);
}

const template = (cols: readonly Column[]): string => cols.map((c) => c.track).join(" ");

function IndexTable({ columns, children }: { columns: readonly Column[]; children: ReactNode }) {
  return (
    <div className="rounded-lg border">
      <div className="grid gap-3 border-b px-2 py-1 text-overline" style={{ gridTemplateColumns: template(columns) }}>
        {columns.map((c) => <span key={c.label} className={cn("truncate", c.right && "text-right")}>{c.label}</span>)}
      </div>
      <div className="p-0.5">{children}</div>
    </div>
  );
}

/** How many of the branches have an open pull request (draft included), watched while shown. */
function useOpenPrs(repo: string, branches: readonly string[]): number {
  const [open, setOpen] = useState<Readonly<Record<string, boolean>>>({});
  const joined = branches.join("\n");
  useEffect(() => {
    if (!repo || !joined) return;
    const stops = joined.split("\n").map((branch) => view.watch("pr.list", { repo, branch }, (r) => {
      const items = r.ok ? r.data.items : r.data?.items;
      if (items) setOpen((o) => ({ ...o, [branch]: items.some((p) => p.state === "open") }));
    }, { select: ["items.state"] }));
    return () => { for (const stop of stops) stop(); };
  }, [repo, joined]);
  return branches.filter((b) => open[b]).length;
}

function DefaultBranchCell({ p }: { p: Project }) {
  const c = p.repo ? p.checks : undefined;
  if (!c) return <span className="text-body-sm text-cf-text-muted">—</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 shrink truncate font-mono text-caption text-cf-text-muted">{c.branch}</span>
      <Checks url={c.failingUrl}><ChecksBadge checks={c.rollup} /></Checks>
    </span>
  );
}

const ROW = "h-9 rounded-md";
const ROW_INNER = "grid h-full items-center gap-3 px-2 text-body";

function ProjectRow({ p, all, worktrees, threads, columns, cols, prefetch }: {
  p: Project; all: readonly Project[]; worktrees: readonly Worktree[]; threads: readonly Thread[]; columns: Columns; cols: string;
  prefetch: ReturnType<typeof usePrefetch>;
}) {
  const id = p.id;
  const key = projectKey(id);
  const setCursor = useNavCursor();
  const { kind } = projectKind(p);
  const mine = useMemo(() => worktrees.filter((w) => w.project === id), [worktrees, id]);
  const step = nextStep(p, mine.length);
  const { working, last } = useMemo(() => projectActivity(threads, id), [threads, id]);
  const hint = useMemo(() => nameHint(all, id), [all, id]);
  const branches = useMemo(() => mine.filter((w) => w.branch && w.branch !== p.defaultBranch).map((w) => w.branch), [mine, p.defaultBranch]);
  const prs = useOpenPrs(p.repo, branches);
  const tidy = cleanable(worktrees, id);
  const renaming = useRenaming(key);
  // The row going (the filter, another page) closes its editor; its blur has renamed by then.
  useEffect(() => () => endRename(key), [key]);
  const main = mine.find((w) => w.isMain)?.path ?? p.path;
  return (
    <RowMenu onOpen={() => setCursor(key)} entries={() => projectMenu(id, { kind, step, cleanup: kind !== "nogit" && p.remotes.length > 0 ? tidy : null, main }, false)}>
      <NavRow navKey={key} activateOnClick className={ROW} onPointerMove={() => prefetch.move(id)} onPointerLeave={prefetch.leave}>
        <span className={ROW_INNER} style={{ gridTemplateColumns: cols }}>
          <span className="flex min-w-0 items-center gap-3">
            <KindIcon kind={kind} />
            {renaming ? (
              <NameEditor name={p.name} label="Project name" validate={(v) => projectNameError(v, all.filter((o) => o.id !== id))} onRename={(name) => void run(view.invoke("project.rename", { project: id, name: name.trim() }))} onDone={() => endRename(key)} />
            ) : (
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate font-medium">{p.name}</span>
                {hint && (
                  <Tip label={hint} whenTruncated>
                    <span className="min-w-0 truncate text-caption text-cf-text-muted">{hint}</span>
                  </Tip>
                )}
              </span>
            )}
          </span>
          {columns.activity && (
            <span className="flex min-w-0 items-center gap-2 text-body-sm text-cf-text-secondary">
              <StatusDot live={working > 0} />
              <span className="truncate">{projectSentence({ working, checkouts: mine.length, git: kind !== "nogit" })}</span>
            </span>
          )}
          {columns.branch && <DefaultBranchCell p={p} />}
          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
            {p.error && (
              <Tip label={`${tildify(p.path)}: ${p.error}`}>
                <span className="min-w-0 truncate text-caption text-cf-error-text">{folderProblem(p)}</span>
              </Tip>
            )}
            {prs > 0 && <Pill tone="success"><GitPullRequest aria-hidden />{prCountLabel(prs)}</Pill>}
            {tidy > 0 && <Pill tone="warning"><Broom aria-hidden />{tidyLabel(tidy)}</Pill>}
            {step === "publish" && <LinkButton onClick={() => publish(id)}>Publish to GitHub</LinkButton>}
            {step === "init" && <LinkButton onClick={() => initGit(id)}>Initialize git</LinkButton>}
          </span>
          {columns.updated && <AgeText at={last} className="truncate text-right" />}
        </span>
      </NavRow>
    </RowMenu>
  );
}

function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" tabIndex={-1} className="shrink-0 truncate text-caption text-cf-link hover:underline" onClick={(e) => { e.stopPropagation(); onClick(); }}>
      {children}
    </button>
  );
}

function WorkspaceRow({ w, all, projects, threads, columns, cols }: {
  w: Workspace; all: readonly Workspace[]; projects: ReadonlyMap<string, Project>; threads: readonly Thread[]; columns: Columns; cols: string;
}) {
  const id = w.id;
  const key = workspaceKey(id);
  const go = useGo();
  const setCursor = useNavCursor();
  const { working, last } = useMemo(() => workspaceActivity(threads, id), [threads, id]);
  const branches = useMemo(() => workspaceWorkingBranches(threads, id), [threads, id]);
  const members = w.projectIds.map((p) => projects.get(p)?.name ?? p).sort((a, b) => a.localeCompare(b));
  const renaming = useRenaming(key);
  useEffect(() => () => endRename(key), [key]);
  const terminal = workspaceHasTerminal(w, projects);
  return (
    <RowMenu onOpen={() => setCursor(key)} entries={() => workspaceMenu(id, terminal, go)}>
      <NavRow navKey={key} activateOnClick className={ROW}>
        <span className={ROW_INNER} style={{ gridTemplateColumns: cols }}>
          <span className="flex min-w-0 items-center gap-3">
            <WorkspaceIcon />
            {renaming ? (
              <NameEditor name={w.name} label="Workspace name" validate={(v) => workspaceNameError(v, all.filter((o) => o.id !== id).map((o) => o.name))} onRename={(name) => void run(view.invoke("workspace.rename", { workspace: id, name: name.trim() }))} onDone={() => endRename(key)} />
            ) : (
              <span className="truncate font-medium">{w.name}</span>
            )}
          </span>
          {columns.activity && (
            <span className="flex min-w-0 items-center gap-2 text-body-sm text-cf-text-secondary">
              <StatusDot live={working > 0} />
              <span className="truncate">{workspaceSentence(working, branches)}</span>
            </span>
          )}
          <span className="truncate text-body-sm text-cf-text-secondary">{members.join(" + ")}</span>
          {columns.branch && <span className="truncate text-caption text-cf-text-muted">{workspaceContents(w)}</span>}
          {columns.updated && <AgeText at={last} className="truncate text-right" />}
        </span>
      </NavRow>
    </RowMenu>
  );
}

function EmptyIndex() {
  const go = useGo();
  return (
    <div className="empty-index flex flex-col items-center px-6 text-center">
      <Folders className="size-6 text-cf-text-muted" aria-hidden />
      <p className="mt-3 text-body font-medium">No projects yet</p>
      <p className="mt-1 max-w-md text-body-sm text-cf-text-muted">A project is a folder or git repository threads work in. Add one to start.</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => void addProject(go, "folder")}><FolderOpen />On this Mac…</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void addProject(go, "github")}><GithubMark />From GitHub…</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void addProject(go, "new")}><FolderPlus />New…</Button>
      </div>
      <p className="mt-5 text-caption text-cf-text-muted">or <span className="font-mono">code-foundry project add ~/src/app</span></p>
    </div>
  );
}

/**
 * The index: the projects by last activity with their status, default branch checks, what needs a
 * look and age; then the workspaces the same way. Columns drop as the pane narrows. A click or Enter
 * opens a row's page; / goes to the filter, Escape there clears it and comes back.
 */
export function IndexPage() {
  const go = useGo();
  const projects = useProjects();
  const workspaces = useWorkspaces();
  const worktrees = useWorktrees();
  const threads = useThreadList();
  const order = useOrder();
  const [query, setQuery] = useState("");
  const filtering = query.trim() !== "";
  const shown = useMemo(() => filterIndex(query, projects.list ?? [], worktrees ?? [], workspaces.list ?? []), [query, projects.list, worktrees, workspaces.list]);
  const projectIds = order.projects.filter((id) => shown.projects.has(id));
  const workspaceIds = order.workspaces.filter((id) => shown.workspaces.has(id));
  const navItems = useMemo(() => [
    ...projectIds.map((id) => ({ key: projectKey(id), activate: () => go({ project: id }) })),
    ...workspaceIds.map((id) => ({ key: workspaceKey(id), activate: () => go({ workspace: id }) })),
  ], [projectIds.join("\n"), workspaceIds.join("\n"), go]); // oxlint-disable-line react/exhaustive-deps
  const nav = useNav(navItems);
  const cursor = nav.ctx.cursor;
  const prefetch = usePrefetch(cursor?.startsWith("p:") ? cursor.slice(2) : null);
  const root = useRef<HTMLDivElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const [content, width] = useWidth();
  const columns = indexColumns(width);
  const projectCols = projectColumns(columns);
  const workspaceCols = workspaceColumns(columns);
  useTakesFocus(root);
  const loaded = projects.list !== undefined;
  const empty = loaded && projects.list?.length === 0;
  const all = projects.list ?? [];
  const allWs = workspaces.list ?? [];

  const header = (
    <>
      <Folders className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
      <h1 className="text-heading">Projects</h1>
      <div className="filter relative ml-1 flex min-w-0 shrink items-center">
        <Search className="filter-icon pointer-events-none absolute size-3.5 text-cf-text-muted" aria-hidden />
        <Input
          ref={filter}
          type="text"
          value={query}
          placeholder="Filter…"
          aria-label="Filter projects and workspaces"
          spellCheck={false}
          autoComplete="off"
          className="filter-input text-body-sm"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            setQuery("");
            root.current?.focus({ preventScroll: true });
          }}
        />
        {!query && <Kbd size="sm" className="filter-kbd absolute" aria-hidden>/</Kbd>}
      </div>
    </>
  );

  return (
    <Page pageKey="index" label="Projects" header={header} contentRef={content} gap="gap-3">
      <NavProvider value={nav.ctx}>
        <div
          ref={root}
          tabIndex={0}
          role="listbox"
          aria-label="Projects and workspaces"
          aria-activedescendant={nav.activeDescendant}
          className="column flex flex-col gap-6"
          data-focus-root
          onKeyDown={(e) => {
            if (e.key === "/" && e.target === e.currentTarget && !e.metaKey && !e.ctrlKey && !e.altKey) {
              e.preventDefault();
              filter.current?.focus();
              return;
            }
            nav.onKeyDown(e);
          }}
        >
          {!loaded ? (
            <p className="px-2 text-body text-cf-text-muted">Loading…</p>
          ) : empty ? (
            <EmptyIndex />
          ) : projectIds.length === 0 && workspaceIds.length === 0 ? (
            <div className="rounded-lg border bg-cf-surface px-4 py-7 text-center text-body text-cf-text-muted">
              Nothing matches “{query.trim()}”. The filter looks at names, GitHub slugs, branches and paths.
            </div>
          ) : (
            <>
              {projectIds.length > 0 && (
                <section>
                  <SectionHeader
                    label="Projects"
                    count={projectIds.length}
                    right={<HeaderButton variant="outline" className="h-7" icon={<FolderPlus />} label="Add project" onClick={() => void addProject(go)} />}
                  />
                  <IndexTable columns={projectCols}>
                    {projectIds.map((id) => {
                      const p = projects.byId.get(id);
                      return p && <ProjectRow key={id} p={p} all={all} worktrees={worktrees ?? []} threads={threads ?? []} columns={columns} cols={template(projectCols)} prefetch={prefetch} />;
                    })}
                  </IndexTable>
                </section>
              )}
              {(workspaceIds.length > 0 || (!filtering && allWs.length === 0)) && (
                <section>
                  <SectionHeader
                    label="Workspaces"
                    count={workspaceIds.length}
                    detail="sets of projects threads start in together"
                    right={<HeaderButton variant="outline" className="h-7" icon={<Layers />} label="Add workspace" onClick={() => void runAsked(view.invoke("workspace.new", {}, { ask: true }))} />}
                  />
                  {workspaceIds.length > 0 ? (
                    <IndexTable columns={workspaceCols}>
                      {workspaceIds.map((id) => {
                        const w = workspaces.byId.get(id);
                        return w && <WorkspaceRow key={id} w={w} all={allWs} projects={projects.byId} threads={threads ?? []} columns={columns} cols={template(workspaceCols)} />;
                      })}
                    </IndexTable>
                  ) : (
                    <p className="text-body-sm text-cf-text-muted">None yet: Add workspace, or <span className="font-mono">code-foundry workspace new</span>.</p>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </NavProvider>
    </Page>
  );
}

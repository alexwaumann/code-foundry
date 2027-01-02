import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, Tip, cn,
} from "@cf/ui";
import { ChevronDown, CloudUpload, Folder, FolderSearch, FolderX, GitBranchPlus, Play, RefreshCw, Trash2 } from "@cf/icons";
import { initGit, locateProject, newTerminalIn, newThreadIn, publish, removeProject, run, runAsked } from "./actions.js";
import { Checks, ChecksBadge, CopyPath, DetailRow, KindIcon, MetaDot, NameEditor, SectionHeader, TitleBlock, useNow } from "./bits.js";
import { ACTION_ICON, CheckoutsTable, Leftovers, worktreeKey } from "./checkouts.js";
import { useActions, useProjects, useTerminals, useThreadList, useWorkspaces, useWorktrees } from "./data.js";
import { checkoutOpenIn, projectMenu } from "./entries.js";
import { OpenInSplit, Overflow } from "./menus.js";
import {
  COMPACT_BELOW, actionsDetail, checkoutOrder, checkoutsHint, cleanable, folderProblem, freshness, inProject, nextStep, projectActivity, projectKind, projectNameError,
  remoteDetail, tildify, worktreesDetail, type Project, type Worktree,
} from "./model.js";
import { NavProvider, useNav } from "./nav.js";
import { Crumb, Page, useGoneToIndex, useTakesFocus, useWidth } from "./page.js";
import { PagePicker } from "./picker.js";
import { IncludeSearch } from "./search.js";
import { endRename, projectKey, useRenaming } from "./state.js";
import { view } from "@cf/view";

/** A note card at the top of a project page (no remote, no git, its folder gone) with its button. */
function KindNote({ icon, children, action, error }: { icon: ReactNode; children: ReactNode; action: ReactNode; error?: boolean }) {
  return (
    <div className="note flex flex-wrap items-center gap-3 rounded-lg border bg-cf-surface px-4 py-3">
      <span className={cn("note-icon flex shrink-0", error ? "text-cf-error-text" : "text-cf-text-muted")}>{icon}</span>
      <p className="note-text min-w-0 flex-1 text-body-sm">{children}</p>
      {action}
    </div>
  );
}

/** A folder without git: no checkouts, so its threads in a sentence and the two ways to start one. */
function ThreadsBlock({ p, main }: { p: Project; main: string }) {
  const threads = useThreadList();
  const { working, open, archived } = useMemo(() => {
    let open = 0;
    let archived = 0;
    for (const t of threads ?? []) {
      if (!inProject(t, p.id)) continue;
      if (t.archivedAt === null) open++;
      else archived++;
    }
    return { working: projectActivity(threads ?? [], p.id).working, open, archived };
  }, [threads, p.id]);
  return (
    <div>
      <SectionHeader label="Threads" detail={`${open === 0 ? "none" : String(open)} open · ${String(archived)} archived`} />
      <div className="rounded-lg border bg-cf-surface px-4 py-3 text-body-sm text-cf-text-muted">
        {working === 0 ? "No thread is working here." : `${String(working)} ${working === 1 ? "thread is" : "threads are"} working here.`}{" "}
        <button type="button" className="text-link hover:underline" onClick={() => newThreadIn(p.id)}>New thread</button>{" "}
        or{" "}
        <button type="button" className="text-link hover:underline" onClick={() => newTerminalIn(main)}>Terminal</button>.
      </div>
    </div>
  );
}

/** git.fetch on the project, then its status read again; the icon spins meanwhile. */
function RefreshButton({ project }: { project: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Tip label={busy ? "Refreshing…" : "Fetch and refresh"}>
      {/* A disabled button takes no hover: the span carries the tooltip while it refreshes. */}
      <span className="inline-flex">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          tabIndex={-1}
          className="refresh-button text-cf-text-muted hover:text-cf-text"
          aria-label="Fetch and refresh"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void run(view.invoke("git.fetch", { project })).finally(() => setBusy(false));
          }}
        >
          <RefreshCw className={cn("size-3", busy && "animate-spin")} />
        </Button>
      </span>
    </Tip>
  );
}

/** How old the main checkout's git state is (model.ts freshness), the failure in red with its error. */
function Freshness({ text, failed, error }: { text: string; failed: boolean; error: string }) {
  if (!failed) return <span className="shrink-0">{text}</span>;
  return (
    <Tip label={error}>
      <span className="shrink-0 text-cf-error-text">{text}</span>
    </Tip>
  );
}

/** The default branch with its checks in one badge, "⊗ main 2/16 failing"; the bare name until they are known. */
function TitleBranch({ p }: { p: Project }) {
  const c = p.repo ? p.checks : undefined;
  if (!c) return p.defaultBranch ? <span className="min-w-0 shrink truncate">{p.defaultBranch}</span> : null;
  return (
    <Checks url={c.failingUrl}>
      <ChecksBadge checks={c.rollup} branch={c.branch} className="title-checks text-caption" />
    </Checks>
  );
}

/**
 * The title block: kind icon and name, and a meta line: the GitHub slug, the kind's meta or without
 * git the path; the default branch with its checks; how old the git state is, with Refresh. A
 * narrow pane drops the slug first; without git the path is all there is and stays.
 */
function ProjectTitle({ p, main, worktrees, compact }: { p: Project; main: Worktree | undefined; worktrees: readonly Worktree[]; compact: boolean }) {
  const { kind, meta } = projectKind(p);
  const git = kind !== "nogit";
  const lead = p.git ? meta : tildify(p.path);
  const showLead = lead !== "" && (!git || !compact);
  const step = nextStep(p, worktrees.length);
  const now = useNow(30_000);
  const fresh = main ? freshness(main, now) : { text: "", failed: false };
  const entries = projectMenu(p.id, { kind, step, cleanup: git && p.remotes.length > 0 ? cleanable(worktrees, p.id) : null, main: main?.path ?? p.path }, true);
  return (
    <TitleBlock
      icon={<KindIcon kind={kind} />}
      name={p.name}
      meta={
        <>
          {showLead && (
            <Tip label={lead} whenTruncated>
              <span className="min-w-0 shrink truncate">{lead}</span>
            </Tip>
          )}
          {git && (
            <>
              {p.defaultBranch !== "" && (
                <>
                  {showLead && <MetaDot />}
                  <TitleBranch p={p} />
                </>
              )}
              {(showLead || p.defaultBranch !== "") && fresh.text !== "" && <MetaDot />}
              {fresh.text !== "" && <Freshness text={fresh.text} failed={fresh.failed} error={main?.error ?? ""} />}
              <RefreshButton project={p.id} />
            </>
          )}
        </>
      }
      right={<Overflow label="More project actions" size="md" entries={entries} />}
    />
  );
}

/** The project's actions by name; at the right "Edit ⌄" (each opens its editor, then New action), or "Add action" without any. */
function ActionsRow({ project }: { project: string }) {
  const actions = useActions(project) ?? [];
  const add = () => void runAsked(view.invoke("action.add", { project }, { ask: true }));
  const right =
    actions.length === 0 ? (
      <Button type="button" variant="ghost" size="sm" tabIndex={-1} className="h-7 text-cf-text-secondary" onClick={add}>Add action</Button>
    ) : (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="sm" tabIndex={-1} className="edit-actions h-7 gap-1 text-cf-text-secondary">
            Edit
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="actions-menu">
          <DropdownMenuLabel className="text-caption font-normal text-cf-text-muted">Edit an action</DropdownMenuLabel>
          {actions.map((a) => {
            const Icon = ACTION_ICON[a.icon as keyof typeof ACTION_ICON] ?? Play;
            return (
              <DropdownMenuItem key={a.id} onSelect={() => void runAsked(view.invoke("action.edit", { action: a.id }, { ask: true }))}>
                <Icon aria-hidden />
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={add}>New action</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  return <DetailRow label="Actions" value={actionsDetail(actions.map((a) => a.name))} right={right} />;
}

/** The project's facts: path (Copy, Open in Finder with its list), remote, worktrees, actions. Without git: path and actions. */
function ProjectDetails({ p, main, worktrees, compact }: { p: Project; main: string; worktrees: readonly Worktree[]; compact: boolean }) {
  const others = worktrees.filter((w) => !w.isMain);
  const remote = remoteDetail(p);
  return (
    <div>
      <SectionHeader label="Details" />
      <div className="detail-card rounded-lg border bg-cf-surface">
        <DetailRow label="Path" value={tildify(p.path)} full={p.path} right={<><CopyPath path={p.path} /><OpenInSplit target={checkoutOpenIn(main)} compact={compact} /></>} />
        {p.git && remote && <DetailRow label="Remote" value={remote} />}
        {p.git && others.length > 0 && <DetailRow label="Worktrees" value={worktreesDetail(others.map((w) => w.path), others.filter((w) => w.managed).length)} />}
        <ActionsRow project={p.id} />
      </div>
    </div>
  );
}

/**
 * A project's page: the header (crumb, picker or the name editor), then its title block, a note for
 * a repository without a remote or a folder without git, the Checkouts table (main and the worktrees
 * a thread is on), Worktrees without threads, Details, and for a git project Search. A project whose
 * folder cannot be read has a note saying so instead of the tables, which would be empty. `reveal`:
 * the checkout whose row takes the cursor once the page lists it; `onRevealed` once it has.
 */
export function ProjectPage({ id, reveal, onRevealed }: { id: string; reveal: string; onRevealed: () => void }) {
  const projects = useProjects();
  const p = projects.byId.get(id);
  const worktrees = useWorktrees(id) ?? [];
  const threads = useThreadList() ?? [];
  const terminals = useTerminals() ?? [];
  const workspaces = useWorkspaces().byId;
  const actions = useActions(id) ?? [];
  const loaded = projects.list !== undefined;
  useGoneToIndex(loaded, p !== undefined);
  const key = projectKey(id);
  const renaming = useRenaming(key);
  // Leaving the page closes its editor (the field's blur has renamed by then).
  useEffect(() => () => endRename(key), [key]);

  const kind = p ? projectKind(p).kind : "git";
  const git = kind !== "nogit";
  const mainWt = worktrees.find((w) => w.isMain);
  const main = mainWt?.path ?? p?.path ?? "";
  const { checkouts, leftovers } = useMemo(() => checkoutOrder(worktrees, threads), [worktrees, threads]);
  const byPath = useMemo(() => new Map(worktrees.map((w) => [w.path, w])), [worktrees]);
  const working = projectActivity(threads, id).working;
  // A checkout's or a leftover's row has no activation: its right-click menu holds what it does.
  const navItems = useMemo(() => (git ? [...checkouts, ...leftovers].map((path) => ({ key: worktreeKey(path) })) : []), [git, checkouts, leftovers]);
  const nav = useNav(navItems, reveal ? worktreeKey(reveal) : null, onRevealed);
  const root = useRef<HTMLDivElement>(null);
  const [content, width] = useWidth();
  const compact = width < COMPACT_BELOW;
  useTakesFocus(root);

  const name = p?.name ?? id;
  const header = renaming && p ? (
    <>
      <Crumb />
      <span className="flex min-w-0 shrink-0 items-center gap-2 px-1">
        <KindIcon kind={kind} />
        <NameEditor
          name={p.name}
          label="Project name"
          validate={(v) => projectNameError(v, (projects.list ?? []).filter((o) => o.id !== id))}
          onRename={(v) => void run(view.invoke("project.rename", { project: id, name: v.trim() }))}
          onDone={() => endRename(key)}
        />
      </span>
    </>
  ) : (
    <>
      <Crumb />
      <PagePicker icon={<KindIcon kind={kind} />} name={name} project={id} />
    </>
  );

  const step = p ? nextStep(p, worktrees.length) : null;
  const rows = (paths: readonly string[]) => paths.flatMap((path) => byPath.get(path) ?? []);
  return (
    <Page pageKey={`project:${id}`} label={name} header={header} contentRef={content}>
      <NavProvider value={nav.ctx}>
        <div
          ref={root}
          tabIndex={0}
          role="listbox"
          aria-label={`${name} checkouts`}
          aria-activedescendant={nav.activeDescendant}
          className="column flex flex-col gap-6"
          data-focus-root
          onKeyDown={nav.onKeyDown}
        >
          {p && (
            <>
              <ProjectTitle p={p} main={mainWt} worktrees={worktrees} compact={compact} />
              {p.error && (
                <KindNote error icon={<FolderX />} action={<div className="flex flex-wrap gap-2">
                  {p.folderGone && <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => locateProject(id)}><FolderSearch />Locate project folder…</Button>}
                  <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => removeProject(id)}><Trash2 />Remove project</Button>
                </div>}>
                  <span className="block font-medium">{folderProblem(p)}.</span>
                  <span className="text-cf-text-secondary">{p.folderGone
                    ? <>Put it back at {tildify(p.path)}, locate it where it went, or remove the project.</>
                    : <>Put it back at {tildify(p.path)}, or remove the project.</>}</span>
                </KindNote>
              )}
              {step === "publish" && (
                <KindNote icon={<CloudUpload />} action={<Button type="button" variant="outline" size="sm" className="h-7" onClick={() => publish(id)}><CloudUpload />Publish to GitHub…</Button>}>
                  This repository has no remote. Threads can commit, but nothing can be pushed and there are no pull requests.
                </KindNote>
              )}
              {step === "init" && (
                <KindNote icon={<Folder />} action={<Button type="button" variant="outline" size="sm" className="h-7" onClick={() => initGit(id)}><GitBranchPlus />Initialize git</Button>}>
                  A plain folder, not a git repository. Threads run in it directly, so there are no worktrees, branches or pull requests.
                </KindNote>
              )}
              {p.error ? null : git ? (
                <div>
                  <SectionHeader label="Checkouts" count={checkouts.length} detail={checkoutsHint(working)} />
                  <CheckoutsTable p={p} rows={rows(checkouts)} threads={threads} workspaces={workspaces} projects={projects.byId} actions={actions} />
                </div>
              ) : (
                <ThreadsBlock p={p} main={main} />
              )}
              {git && !p.error && <Leftovers p={p} rows={rows(leftovers)} clean={cleanable(worktrees, id)} threads={threads} terminals={terminals} />}
              <ProjectDetails p={p} main={main} worktrees={worktrees} compact={compact} />
              {git && !p.error && <IncludeSearch p={p} />}
            </>
          )}
        </div>
      </NavProvider>
    </Page>
  );
}

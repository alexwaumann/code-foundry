import { useEffect, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { appendProgress, cloneRepo, lookupGitHub, searchGitHub, type CloneProgressView, type GitHubRepoView } from "@/api/addProject";
import { errorMessage, isAbort } from "@/api/stream";
import { DialogButton, DialogButtons, DialogNotice } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { parseGitHubInput } from "@/lib/githubRef";
import { tildify } from "@/lib/path";
import { projectsDirFrom } from "@/lib/publish";
import { cn } from "@/lib/utils";
import { registerFolder } from "@/stores/addProject";
import { useSettingsStore } from "@/stores/settings";
import { useAddProjectSession } from "./session";

/** What the tab shows under the input. */
type View =
  | { kind: "idle" }
  | { kind: "loading"; what: string }
  | { kind: "results"; query: string; repos: GitHubRepoView[] }
  | { kind: "message"; text: string };

type Clone = { state: "idle" } | { state: "running"; lines: CloneProgressView[] } | { state: "failed"; lines: CloneProgressView[]; error: string };

function Badge({ children, tone = "muted" }: { children: string; tone?: "muted" | "amber" }) {
  const cls = tone === "amber" ? "border-cf-warning/40 text-cf-warning-text" : "border-cf-border text-cf-text-muted";
  return <span className={`shrink-0 rounded-sm border px-1.5 py-px text-overline ${cls}`}>{children}</span>;
}

function RepoBadges({ repo }: { repo: GitHubRepoView }) {
  return (
    <>
      {repo.visibility && repo.visibility !== "public" && <Badge>{repo.visibility}</Badge>}
      {repo.fork && <Badge>fork</Badge>}
      {repo.archived && <Badge tone="amber">archived</Badge>}
    </>
  );
}

function ResultRow({ repo, picked, disabled, onPick }: { repo: GitHubRepoView; picked: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={picked}
      disabled={disabled && !picked}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-sm px-2.5 py-1.5 text-left outline-none hover:bg-cf-control-hover focus-visible:bg-cf-control-hover disabled:opacity-50",
        picked && "bg-cf-control-hover",
      )}
      onClick={onPick}
      data-testid="add-project-github-result"
      data-slug={repo.slug}
      data-picked={picked || undefined}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-body font-mono">{repo.slug}</span>
        <RepoBadges repo={repo} />
        {repo.clonePathExists && <span className="ml-auto shrink-0 text-caption">already cloned</span>}
      </span>
      {repo.description && <span className="line-clamp-1 text-caption">{repo.description}</span>}
    </button>
  );
}

function ProgressLog({ lines }: { lines: readonly CloneProgressView[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <div ref={ref} className="max-h-40 overflow-y-auto rounded-md border bg-cf-surface-sunken/30 px-3 py-2 text-caption-sm font-mono leading-relaxed text-cf-text" data-testid="add-project-clone-progress">
      {lines.length === 0 ? (
        <div className="text-cf-text-muted">Starting the clone…</div>
      ) : (
        lines.map((l, i) => (
          <div key={i} className="break-all whitespace-pre-wrap" data-testid="add-project-clone-line" data-transient={l.transient ? "true" : undefined}>
            {l.line}
          </div>
        ))
      )}
    </div>
  );
}

/** Looks owner/name up on GitHub: its one result, picked, or that there is none; only once the answer is in. */
async function showLookup(owner: string, name: string, signal: AbortSignal, setView: (v: View) => void, setPicked: (r: GitHubRepoView | null) => void): Promise<void> {
  const slug = `${owner}/${name}`;
  const repo = await lookupGitHub(owner, name, undefined, signal);
  if (signal.aborted) return;
  setView(repo ? { kind: "results", query: slug, repos: [repo] } : { kind: "message", text: `No repository ${slug} on GitHub, or you cannot see it.` });
  setPicked(repo);
}

/**
 * GitHub: one input for an https://github.com URL, owner/repo, or search text. Enter in it looks
 * up an exact repository or searches (up to 20 results); nothing is sent while typing. A click
 * picks a result, and the line under the list says where it goes; Clone streams gh's progress
 * and, on success, closes the dialog on the new project. A destination that exists already is
 * added as it is.
 */
export function GitHubTab({ active }: { active: boolean }) {
  // project.add with a repository opens the tab on it, looked up: Clone stays the user's click.
  // Each opening draws the tab afresh (AddProjectDialog), so this is that opening's repository.
  const session = useAddProjectSession();
  const [given] = useState(() => session.repo);
  const [givenRepo] = useState(() => {
    const parsed = parseGitHubInput(given ?? "");
    return parsed.kind === "repo" ? parsed : null;
  });
  const [text, setText] = useState(given ?? "");
  // Where a clone goes before one is picked: the daemon's own projects folder, as in New.
  const projectsDir = useSettingsStore((s) => projectsDirFrom(s.snapshot?.path));
  const inputRef = useRef<HTMLInputElement>(null);
  // The tab stays mounted while hidden (a clone keeps running): focus it when shown.
  // Next frame: a click on the tab focuses the tab after its mousedown switched tabs.
  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [active]);
  const [view, setView] = useState<View>(() => (givenRepo ? { kind: "loading", what: `Looking up ${givenRepo.owner}/${givenRepo.name}…` } : { kind: "idle" }));
  const [picked, setPicked] = useState<GitHubRepoView | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [clone, setClone] = useState<Clone>({ state: "idle" });
  const [adding, setAdding] = useState(false);
  const ctl = useRef<AbortController | null>(null);
  const cloneCtl = useRef<AbortController | null>(null);
  // Closing the dialog cancels a lookup and a clone in flight; the daemon removes the clone.
  useEffect(
    () => () => {
      ctl.current?.abort();
      cloneCtl.current?.abort();
    },
    [],
  );
  const cloning = clone.state === "running";

  const go = async () => {
    const parsed = parseGitHubInput(text);
    if (parsed.kind === "empty" || cloning) return;
    if (parsed.kind === "error") {
      setInputError(parsed.message);
      return;
    }
    setInputError(null);
    setPicked(null);
    setClone({ state: "idle" });
    session.refusalGone();
    ctl.current?.abort();
    const ac = new AbortController();
    ctl.current = ac;
    try {
      if (parsed.kind === "repo") {
        setView({ kind: "loading", what: `Looking up ${parsed.owner}/${parsed.name}…` });
        await showLookup(parsed.owner, parsed.name, ac.signal, setView, setPicked);
      } else {
        setView({ kind: "loading", what: `Searching GitHub for “${parsed.query}”…` });
        const repos = await searchGitHub(parsed.query, undefined, ac.signal);
        if (ac.signal.aborted) return;
        setView({ kind: "results", query: parsed.query, repos });
      }
    } catch (err) {
      if (isAbort(err) || ac.signal.aborted) return;
      setView({ kind: "message", text: errorMessage(err) });
    }
  };

  // The opening's repository, looked up as the tab shows (its view starts as the lookup).
  useEffect(() => {
    if (givenRepo === null) return;
    const ac = new AbortController();
    ctl.current = ac;
    showLookup(givenRepo.owner, givenRepo.name, ac.signal, setView, setPicked).catch((err: unknown) => {
      if (!isAbort(err) && !ac.signal.aborted) setView({ kind: "message", text: errorMessage(err) });
    });
    return () => {
      ac.abort();
    };
  }, [givenRepo]);

  const start = async (repo: GitHubRepoView) => {
    cloneCtl.current?.abort();
    const ac = new AbortController();
    cloneCtl.current = ac;
    let lines: CloneProgressView[] = [];
    setClone({ state: "running", lines });
    session.working(true);
    const refusal = await session.adding(async () => {
      try {
        const added = await cloneRepo(
          repo.owner,
          repo.name,
          (p) => {
            lines = appendProgress(lines, p);
            setClone({ state: "running", lines });
          },
          undefined,
          ac.signal,
        );
        return { what: { project: added.id }, notice: { title: `Cloned ${repo.slug}` } };
      } catch (err) {
        session.working(false);
        // Stopped (closed, or another clone started): nothing to say.
        if (ac.signal.aborted) throw new DOMException("stopped", "AbortError");
        throw err;
      }
    }, `Could not clone ${repo.slug}`);
    if (refusal !== null) setClone({ state: "failed", lines, error: refusal });
  };

  // The destination exists (cloned before, by hand or by the app): add that folder.
  const addExisting = async (repo: GitHubRepoView) => {
    setAdding(true);
    const refusal = await session.adding(async () => {
      const added = await registerFolder(repo.clonePath);
      return { what: { project: added.id }, notice: { title: `Added ${added.name}` } };
    }, "Could not add the folder");
    if (refusal !== null) {
      setClone({ state: "failed", lines: [], error: refusal });
      setAdding(false);
    }
  };

  // One line above the buttons: the input's error, else the clone's, else what GitHub answered.
  const notice: [string, string] | null = inputError
    ? [inputError, "add-project-github-error"]
    : clone.state === "failed"
      ? [clone.error, "add-project-clone-error"]
      : view.kind === "message"
        ? [view.text, "add-project-github-message"]
        : null;
  const mainLabel = picked?.clonePathExists ? (adding ? "Adding…" : "Add folder") : cloning ? "Cloning…" : clone.state === "failed" ? "Clone again" : "Clone";
  return (
    <div data-testid="add-project-github">
      <div className="grid gap-3">
        <div className="relative flex min-w-0 items-center">
          <Search className="pointer-events-none absolute left-2.5 size-4 opacity-50" aria-hidden />
          <Input
            ref={inputRef}
            disabled={cloning}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setInputError(null);
            }}
            onKeyDown={(e) => {
              // Enter here looks up or searches: it is this field's own, not the dialog's Clone.
              if (e.key !== "Enter" || e.metaKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void go();
            }}
            placeholder="Search GitHub, owner/repo, or a link"
            aria-label="GitHub repository or search"
            className="pl-8"
            spellCheck={false}
            autoComplete="off"
            data-testid="add-project-github-input"
          />
        </div>
        {view.kind === "loading" && (
          <p className="flex items-center gap-2 text-caption" data-testid="add-project-github-loading">
            <Loader2 className="size-3 animate-spin" aria-hidden /> {view.what}
          </p>
        )}
        {view.kind === "results" &&
          (view.repos.length === 0 ? (
            <p className="text-caption" data-testid="add-project-github-message">
              No repositories match “{view.query}”.
            </p>
          ) : (
            <div className="flex max-h-72 flex-col gap-px overflow-y-auto rounded-md border p-1" role="listbox" aria-label="Repositories" data-testid="add-project-github-results">
              {view.repos.map((r) => (
                <ResultRow
                  key={r.slug}
                  repo={r}
                  picked={picked?.slug === r.slug}
                  disabled={cloning || adding}
                  onPick={() => {
                    setPicked(r);
                    setClone({ state: "idle" });
                    session.refusalGone();
                  }}
                />
              ))}
            </div>
          ))}
        <p className="truncate text-caption" data-testid="add-project-clone-dest">
          Goes in <span className="font-mono">{picked ? tildify(picked.clonePath) : `${tildify(projectsDir)}/<owner>/<repo>`}</span>
        </p>
        {picked?.clonePathExists && (
          <p className="text-caption text-cf-warning-text" data-testid="add-project-clone-exists">
            That folder is there already, so it is added as it is.
          </p>
        )}
        {(cloning || (clone.state === "failed" && clone.lines.length > 0)) && <ProgressLog lines={clone.lines} />}
        {cloning && <p className="text-caption">Closing the dialog cancels the clone.</p>}
      </div>
      {notice && (
        <DialogNotice tone="error" className="whitespace-pre-wrap" data-testid={notice[1]}>
          {notice[0]}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton onClick={session.close} data-testid="add-project-github-cancel">
          Cancel
        </DialogButton>
        <DialogButton
          main
          disabled={!picked || cloning || adding}
          onClick={() => {
            if (!picked) return;
            if (picked.clonePathExists) void addExisting(picked);
            else void start(picked);
          }}
          data-testid="add-project-clone"
        >
          {mainLabel}
        </DialogButton>
      </DialogButtons>
    </div>
  );
}

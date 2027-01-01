import { useContext, useMemo, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { IN_DRAWN_LINE, TAG_ACCENT, tagClass } from "@/components/compose/tagStyle";
import { Tip } from "@/components/ui/tooltip";
import { fileName, normalizePath } from "@/lib/filePath";
import { chipTarget, type PathMatch, type PathPlace } from "@/lib/pathChips";
import { cn } from "@/lib/utils";
import { openFileInPanel, pressFile } from "@/stores/filePanel";
import { useThreadsStore } from "@/stores/threads";
import { useFinderCheckouts } from "@/components/palette/useFileFinder";
import { FileChoices } from "./FileChoices";
import { useInferredFiles, useViewableFile } from "./useViewableFile";
import { usePathLabel } from "./usePathLabel";
import { PathPlaceContext, useThreadCtx } from "./context";

/** The place a chip's path resolves against under this component; null: it is no chip (PathPlaceContext refused it). */
function usePathPlace(path: string): PathPlace | null {
  const place = useContext(PathPlaceContext);
  const { threadId, cwd } = useThreadCtx();
  const project = useThreadsStore((s) => s.byId[threadId]?.projectId ?? "");
  if (typeof place === "function") return place(path);
  return place ?? { project, base: cwd };
}

function useTarget(match: Pick<PathMatch, "path" | "line" | "endLine">) {
  const place = usePathPlace(match.path);
  const target = place && chipTarget(match, place);
  const verified = useViewableFile(target?.path ?? null);
  return { target, verified };
}

function fileOpen(target: ReturnType<typeof chipTarget>) {
  const open = () => {
    openFileInPanel("current", target);
  };
  return {
    resolved: target.path,
    handlers: {
      onPointerDown: () => {
        pressFile("current", target);
      },
      onClick: (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        open();
      },
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        open();
      },
    },
  };
}

/** Keep the original markdown visible until the daemon confirms the file. */
export function PathChip({ match, fallback }: { match: PathMatch; fallback: ReactNode }) {
  const { target, verified } = useTarget(match);
  if (target && verified === true) return <ResolvedChip match={match} target={target} />;
  if (target?.project && verified === "missing" && !match.path.startsWith("/") && !match.path.startsWith("~/") && !match.path.split("/").includes("..")) {
    return <MissingPath match={match} fallback={fallback} place={target} />;
  }
  return <>{fallback}</>;
}

/** Mount checkout subscriptions only for genuine misses. A standalone File
 * tab can infer within its own checkout, never an unrelated active thread. */
function MissingPath({ match, fallback, place }: { match: PathMatch; fallback: ReactNode; place: PathPlace }) {
  const { threadId } = useThreadCtx();
  const { checkouts, names } = useFinderCheckouts(threadId);
  const sources = useMemo(() => {
    const primary = { projectId: place.project, path: place.base };
    const members = checkouts[0]?.projectId === primary.projectId ? checkouts.slice(1) : [];
    return [primary, ...members];
  }, [checkouts, place.project, place.base]);
  const path = normalizePath(match.path);
  const matches = useInferredFiles(path, sources);
  const first = matches?.[0];
  if (!first) return <>{fallback}</>;
  if (matches.length > 1) return <FileChoices key={JSON.stringify([sources, path])} match={match} sources={sources} names={names} />;
  const target = chipTarget({ ...match, path: first.path }, first);
  return <ResolvedChip match={match} target={target} />;
}

function ResolvedChip({ match, target }: { match: PathMatch; target: ReturnType<typeof chipTarget> }) {
  const open = fileOpen(target);
  const label = usePathLabel(open.resolved, fileName(match.path));
  const suffix = match.text.slice(match.path.length);
  // Find and citations index the original token, independent of verification.
  // Preserve its prefix in the text walk and exclude any added checkout context.
  const visible = match.path.endsWith(label) ? label : fileName(match.path);
  const extra = label.slice(0, label.length - visible.length);
  const prefix = match.path.slice(0, match.path.length - visible.length);
  return (
    <>
      {prefix && <span hidden>{prefix}</span>}
      <Tip label={open.resolved + suffix}>
        <span
          role="button"
          tabIndex={0}
          className={tagClass(false, cn(TAG_ACCENT.file, IN_DRAWN_LINE, "cursor-pointer font-mono font-normal select-text focus-visible:outline-2 focus-visible:outline-cf-focus/60"))}
          data-testid="path-chip"
          data-path={match.path}
          {...open.handlers}
        >
          <FileText className="size-[1em] shrink-0 opacity-70" aria-hidden />
          <span className="flex min-w-0 items-center">
            <span className="min-w-0 truncate [direction:rtl]">
              <bdi>
                {extra && <span data-cite-skip>{extra}</span>}
                {visible}
              </bdi>
            </span>
            {suffix && <span className="shrink-0 text-cf-text-muted">{suffix}</span>}
          </span>
        </span>
      </Tip>
    </>
  );
}

/**
 * A tool row's path (Read, Edit, MultiEdit, Write, NotebookEdit; lib/toolSummary
 * toolFileTarget): the row's own label parts, quiet until hovered, when the tag's tint shows
 * it opens the file (at `line`). The rest of the row still expands and collapses it.
 */
export function ToolPathChip({ path, line, children }: { path: string; line?: number; children: ReactNode }) {
  const { target, verified } = useTarget({ path, ...(line !== undefined && { line }) });
  if (!target || verified !== true) return <>{children}</>;
  const open = fileOpen(target);
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={`Open ${fileName(path)}`}
      className={cn(
        TAG_ACCENT.file,
        "-mx-0.5 cursor-pointer rounded-sm border border-transparent px-1 hover:border-[color-mix(in_oklab,var(--chip-accent)_48%,var(--cf-border))] hover:bg-[color-mix(in_oklab,var(--chip-accent)_17%,transparent)] focus-visible:outline-2 focus-visible:outline-cf-focus/60",
      )}
      data-testid="tool-path-chip"
      data-path={path}
      {...open.handlers}
    >
      {children}
    </span>
  );
}

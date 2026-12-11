import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { NoProjectBadge, ProjectBadge, WorkspaceBadge } from "./ProjectRows";
import { fitPlaces, placeKey, placeOf, recentPlaces, type RecentPlace } from "./recentPlaces";
import { useProjectRows } from "./useProjectRows";
import { useSwitchTarget } from "./useSwitchTarget";
import type { ComposeTarget } from "@/lib/compose";
import { cn } from "@/lib/utils";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import { useWorkspacesStore } from "@/stores/workspaces";

/** The badge a place shows before its name, at `className`'s size. */
export function PlaceMark({ place, className }: { place: RecentPlace | "none"; className: string }) {
  const projectName = useProjectsStore((s) => (place !== "none" && place.kind === "project" ? (s.byId[place.id]?.name ?? place.id) : ""));
  if (place === "none") return <NoProjectBadge className={className} />;
  if (place.kind === "workspace") return <WorkspaceBadge className={className} />;
  return <ProjectBadge name={projectName} className={className} />;
}

type PlaceSet = { projectIds: readonly string[]; workspaceId: string; primary?: string };

/**
 * The place a set's badge shows: its workspace, else its primary project (the first it
 * has without one); none for an empty set.
 */
function setPlace(set: PlaceSet): RecentPlace | undefined {
  if (set.workspaceId) return { kind: "workspace", id: set.workspaceId };
  const first = set.primary && set.projectIds.includes(set.primary) ? set.primary : set.projectIds[0];
  return first ? { kind: "project", id: first } : undefined;
}

const SMALL_MARK = "size-4.5 rounded-sm";

/** A focus ring the composer's other controls share. */
const RING = "outline-none focus-visible:ring-[3px] focus-visible:ring-cf-focus/50";

/**
 * The line under the composer's place box. With a place: "or work without a project", which
 * moves the draft to No project. On No project: "or pick" and the places most recently
 * worked in (recentPlaces), each a one-click pick as the switcher's row would be.
 * The line never wraps: entries that do not fit are left off, last first, down to one,
 * whose name is then cut (recentPlaces fitPlaces). Each control is a composer Tab stop.
 */
export function PlaceLine({ target, disabled, focusPrompt, tabId }: { target: ComposeTarget; disabled: boolean; focusPrompt: () => void; tabId?: string }) {
  const picks = useSwitchTarget(target, focusPrompt, tabId);
  if (target.kind !== "home") {
    return (
      <p className="text-caption">
        <button
          type="button"
          disabled={disabled}
          data-compose-stop
          data-testid="composer-without-project"
          onClick={picks.pickNoProject}
          className={cn("cursor-pointer rounded-sm text-cf-text-muted underline decoration-cf-text-muted/40 underline-offset-3 hover:text-cf-text hover:decoration-current disabled:cursor-default disabled:opacity-50", RING)}
        >
          or work without a project
        </button>
      </p>
    );
  }
  const onPick = (p: RecentPlace) => {
    if (p.kind === "workspace") picks.pickWorkspace(p.id);
    else picks.pickProject(p.id);
  };
  return <RecentLine disabled={disabled} onPick={onPick} />;
}

/** The places the no-project composer offers, as placeKey strings (stable for a shallow compare). */
function useRecentKeys(): string[] {
  const { projects, workspaces } = useProjectRows();
  return useThreadsStore(useShallow((s) => recentPlaces(Object.values(s.byId), projects, workspaces).map(placeKey)));
}

function RecentLine({ disabled, onPick }: { disabled: boolean; onPick: (p: RecentPlace) => void }) {
  const keys = useRecentKeys();
  const places = useMemo(() => keys.map(placeOf), [keys]);
  const outer = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ count: places.length, squeeze: false });
  useLayoutEffect(() => {
    const el = outer.current;
    const pr = probe.current;
    if (!el || !pr) return;
    const measure = () => {
      const [lead, ...entries] = [...pr.children].map((c) => c.getBoundingClientRect().width);
      const gap = parseFloat(getComputedStyle(pr).columnGap) || 0;
      setFit(fitPlaces({ avail: el.getBoundingClientRect().width, lead: lead ?? 0, entries, gap }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(pr);
    return () => {
      ro.disconnect();
    };
  }, [places]);
  if (places.length === 0) return null;
  const shown = places.slice(0, Math.max(fit.count, 1));
  const lineClass = "flex items-center gap-1.5 whitespace-nowrap text-caption";
  return (
    <div ref={outer} className="relative flex w-full min-w-0 justify-center" data-testid="composer-recents">
      <div className={cn(lineClass, "min-w-0")}>
        <span className="shrink-0">or pick</span>
        {shown.map((p) => (
          <button
            key={placeKey(p)}
            type="button"
            disabled={disabled}
            data-compose-stop
            data-testid="composer-recent"
            data-place={placeKey(p)}
            onClick={() => {
              onPick(p);
            }}
            className={cn(
              "flex h-6 cursor-pointer items-center gap-1.5 rounded-md pr-1.5 pl-0.5 text-cf-text hover:bg-cf-control-hover disabled:cursor-default disabled:opacity-50",
              fit.squeeze ? "min-w-0" : "shrink-0",
              RING,
            )}
          >
            <PlaceMark place={p} className={SMALL_MARK} />
            <PlaceName place={p} className="min-w-0 truncate" />
          </button>
        ))}
      </div>
      {/* Every entry at its natural width, unseen: what fitPlaces measures. Not focusable, not read. */}
      <div ref={probe} aria-hidden className={cn(lineClass, "invisible absolute top-0 left-0 w-max")}>
        <span className="shrink-0">or pick</span>
        {places.map((p) => (
          <span key={placeKey(p)} className="flex h-6 shrink-0 items-center gap-1.5 pr-1.5 pl-0.5">
            <PlaceMark place={p} className={SMALL_MARK} />
            <PlaceName place={p} />
          </span>
        ))}
      </div>
    </div>
  );
}

/** A place's name: the workspace's or the project's (its id while unknown). */
function PlaceName({ place, className }: { place: RecentPlace; className?: string }) {
  const name = useProjectsStore((s) => (place.kind === "project" ? (s.byId[place.id]?.name ?? place.id) : ""));
  const wsName = useWorkspacesStore((s) => (place.kind === "workspace" ? (s.byId[place.id]?.name ?? place.id) : ""));
  return <span className={className}>{place.kind === "workspace" ? wsName : name}</span>;
}

/** The place box's badge (Composer): the house on No project, else the set's (setPlace); none for an empty set. */
export function SetMark({ noProject, set }: { noProject: boolean; set: PlaceSet }) {
  const p = noProject ? "none" : setPlace(set);
  return p ? <PlaceMark place={p} className="size-5 rounded-sm" /> : null;
}

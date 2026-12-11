import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { fitPlaces, placeKey, placeOf, recentPlaces, type RecentPlace } from "./recentPlaces";
import { useProjectRows } from "./useProjectRows";
import { useSwitchTarget } from "./useSwitchTarget";
import type { ComposeTarget } from "@/lib/compose";
import { cn } from "@/lib/utils";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import { useWorkspacesStore } from "@/stores/workspaces";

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
  const lineClass = "flex items-center gap-1 whitespace-nowrap text-caption";
  const nameClass = "flex h-6 items-center px-1.5 font-medium";
  // Each separator belongs to the entry after it, including in the width probe.
  const entries = (measuring: boolean) =>
    (measuring ? places : shown).map((p, i) => (
      <span key={placeKey(p)} className={cn("flex items-center gap-1", measuring || !fit.squeeze ? "shrink-0" : "min-w-0")}>
        {i > 0 && <span aria-hidden>·</span>}
        {measuring ? (
          <PlaceName place={p} className={nameClass} />
        ) : (
          <button
            type="button"
            disabled={disabled}
            data-compose-stop
            data-testid="composer-recent"
            data-place={placeKey(p)}
            onClick={() => {
              onPick(p);
            }}
            className={cn(nameClass, "min-w-0 cursor-pointer rounded-md text-cf-text underline-offset-3 hover:bg-cf-control-hover hover:underline disabled:cursor-default disabled:opacity-50", RING)}
          >
            <PlaceName place={p} className="min-w-0 truncate" />
          </button>
        )}
      </span>
    ));
  const lead = <span className="shrink-0 pr-0.5">or pick</span>;
  return (
    <div ref={outer} className="relative flex w-full min-w-0 justify-center" data-testid="composer-recents">
      <div className={cn(lineClass, "min-w-0")}>
        {lead}
        {entries(false)}
      </div>
      {/* Every entry at its natural width, unseen: what fitPlaces measures. Not focusable, not read. */}
      <div ref={probe} aria-hidden className={cn(lineClass, "invisible absolute top-0 left-0 w-max")}>
        {lead}
        {entries(true)}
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

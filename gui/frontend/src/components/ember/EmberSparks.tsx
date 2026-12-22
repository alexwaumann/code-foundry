import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type Ref, type RefObject } from "react";
import { Tip } from "@/components/ui/tooltip";
import { waitingFollowUps } from "@/lib/emberFollowUps";
import { placesIn, type SparkThread } from "@/lib/emberSparks";
import { useEmberStore } from "@/stores/ember";
import { openThread } from "@/stores/openThread";
import { useThreadsStore } from "@/stores/threads";
import { emberCrew, useEmberHere, useEmberOut } from "./place/ember";
import type { CrewView, SparkCrew } from "./rig/crew";
import type { Vec } from "./rig/pose";
import { SparkView } from "./rig/sparkView";
import type { Spark } from "./rig/spark";
import { attachCrew } from "./rig/stage";

const useCrew = (crew: SparkCrew): CrewView => useSyncExternalStore(crew.subscribe, crew.snapshot);

/** The art, 24 units wide with the floor 26 down, moved by rig/sparkView.ts. */
function SparkArt({ spark, draw }: { spark: Spark; draw: (spark: Spark, svg: SVGSVGElement) => () => void }) {
  const ref = useCallback((svg: SVGSVGElement | null) => svg ? draw(spark, svg) : undefined, [draw, spark]);
  return (
    <svg ref={ref} className="spark" viewBox="-12 -17 24 28" data-testid="ember-spark-art" data-thread={spark.id || undefined}>
      <path d="M-9 1Q-9 -3 -6 -7L-5 -4Q0 -7 0 -14Q6 -10 5 -5L7 -7Q12 2 7 6Q4 9 0 9Q-9 9 -9 1" fill="var(--cf-flame-orange)" />
      <path d="M-7 2Q-7 -1 -4 -3L-3 -1Q1 -4 1 -7Q7 -1 7 3Q7 7 0 7Q-7 7 -7 2" fill="var(--cf-flame-gold)" />
      <path data-part="eyes" className="line" d="M-2.8 0V2M2.8 0V2" />
      <path data-part="smile" className="line" d="M-4.4 2Q-2.8 -1 -1.2 2M1.2 2Q2.8 -1 4.4 2" opacity="0" />
      <g data-part="call" className="call" opacity="0">
        <path d="M8 -20A2.6 2.6 0 0 1 13 -19L11 -13.5C10.5 -12.5 8.5 -12.8 8.4 -14Z" />
        <circle cx="9.2" cy="-10.3" r="1.7" />
      </g>
    </svg>
  );
}

/** Every spark that can be seen, from the feet of the Ember it is drawn beside: the one place they are drawn. */
export function SparkArts({ crew, ref }: { crew: SparkCrew; ref?: Ref<HTMLSpanElement> }) {
  const view = useCrew(crew);
  const [views] = useState(() => new Map<Spark, SparkView>());
  const draw = useCallback((spark: Spark, svg: SVGSVGElement) => {
    const drawn = new SparkView(svg);
    views.set(spark, drawn);
    drawn.draw(spark);
    return () => { views.delete(spark); };
  }, [views]);
  useLayoutEffect(() => attachCrew(crew, (spark) => { views.get(spark)?.draw(spark); }), [crew, views]);
  // A header that changes size moves them without a frame of their own.
  useLayoutEffect(() => { for (const [spark, drawn] of views) drawn.draw(spark); }, [view, views]);
  return (
    <span ref={ref} aria-hidden className="cf-ember-sparks">
      {view.sparks.map((s) => <SparkArt key={s.key} spark={s} draw={draw} />)}
    </span>
  );
}

/**
 * Beside an Ember outside its chat's header a spark only flies: out to `count`, the number that
 * stands for the threads there, and home from it. Without a number (the rail) it is just spat out.
 */
export function SparkFlights({ crew, count }: { crew: SparkCrew; count?: RefObject<HTMLElement | null> }) {
  const feet = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    crew.ground({
      ember: feet.current?.parentElement?.offsetWidth ?? 0, places: [],
      count: (): Vec | null => {
        const to = count?.current?.getBoundingClientRect();
        const from = feet.current?.getBoundingClientRect();
        // The number's icon, which it begins with.
        return to?.width && from ? { x: to.left + 6 - from.left, y: to.bottom - from.top } : null;
      },
    });
  }, [count, crew]);
  return <SparkArts crew={crew} ref={feet} />;
}

/** Clear of the header's buttons by this much. */
const GAP = 6;

/**
 * One spark for each thread that works or waits on the user, on Ember's floor line in the
 * chat's header (docs/notes/ember-flame.md). It sits between the header's two groups of
 * buttons and takes the places there is room for between them. Only while Ember is in `place`,
 * this header's, or has left it for the composer below: they come and go with it.
 */
export function HeaderSparks({ place, ...header }: { place: string } & Header) {
  const here = useEmberHere(place);
  const out = useEmberOut(place);
  return here || out ? <Seated crew={emberCrew} {...header} /> : null;
}

interface Header { threadId: string; left: RefObject<HTMLElement | null>; right: RefObject<HTMLElement | null> }

function Seated({ crew, threadId, left, right }: { crew: SparkCrew } & Header) {
  const view = useCrew(crew);
  const feet = useRef<HTMLDivElement>(null);
  const own = useThreadsStore((s) => s.byId[threadId]?.status === "attention");
  const due = useEmberStore((s) => waitingFollowUps(s.board).length > 0);
  useLayoutEffect(() => { crew.calls(own || due); }, [crew, own, due]);
  // Not a layout effect: the group after this one has no ref yet when those run.
  useEffect(() => {
    const header = feet.current?.closest("[data-pane-header]");
    const groups = [left.current, right.current];
    if (!header || !feet.current || !groups[0] || !groups[1]) return;
    const [el, before, after] = [feet.current, groups[0], groups[1]];
    let last = "";
    const measure = () => {
      const box = header.getBoundingClientRect();
      if (!box.width) return;
      // The layer is as wide as Ember. The page's zoom scales every box alike.
      const ember = el.offsetWidth;
      const zoom = el.getBoundingClientRect().width / ember || 1;
      const middle = box.left + box.width / 2;
      const room = {
        left: (middle - before.getBoundingClientRect().right) / zoom - GAP,
        right: (after.getBoundingClientRect().left - middle) / zoom - GAP,
      };
      const places = placesIn(room, ember);
      const key = `${String(ember)}:${places.join()}`;
      if (key === last) return;
      last = key;
      crew.ground({ ember, places });
    };
    measure();
    // On the next frame: seating them renders, and the observer may not see its own doing.
    let frame = 0;
    const sizes = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    for (const box of [header, el, before, after]) sizes.observe(box);
    return () => {
      sizes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [crew, left, right]);
  return (
    <div ref={feet} role="group" aria-label="Threads at work" className="cf-ember-sparks" data-place="header" data-testid="ember-sparks">
      {view.seated.map((s) => <SparkButton key={s.id} thread={s} x={s.x} />)}
      {view.more && <More {...view.more} />}
    </div>
  );
}

const at = (x: number): CSSProperties => ({ left: `calc(50% + ${String(x)}px)` });

function SparkButton({ thread, x }: { thread: SparkThread; x: number }) {
  return (
    <Tip side="bottom" label={<ThreadLine thread={thread} />}>
      <button type="button" className="spot cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-cf-focus" style={at(x)}
        aria-label={`${thread.name}: ${thread.doing}`} data-testid="ember-spark" data-thread={thread.id} data-asks={thread.asks || undefined}
        onClick={() => { openThread(thread.id); }} />
    </Tip>
  );
}

function ThreadLine({ thread }: { thread: SparkThread }) {
  return (
    <span className="flex flex-col">
      <span className="font-semibold">{thread.name}</span>
      <span className={thread.asks ? "text-cf-warning-text" : "text-cf-text-muted"}>{thread.doing}</span>
    </span>
  );
}

/** The rest of them, those the board only counts too. */
function More({ x, count, named }: NonNullable<CrewView["more"]>) {
  const unnamed = count - named.length;
  const lines = named.map((t) => `${t.name}: ${t.doing}`);
  if (unnamed) lines.push(`${String(unnamed)} ${lines.length ? "more " : ""}${unnamed === 1 ? "thread" : "threads"}`);
  return (
    <Tip side="bottom" label={lines.join("\n")}>
      <span className="spot more text-caption-sm text-cf-text-muted tabular-nums" style={at(x)} data-testid="ember-sparks-more">+{count}</span>
    </Tip>
  );
}

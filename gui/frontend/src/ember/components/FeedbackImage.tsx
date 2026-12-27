import { useId, useState, type PointerEvent } from "react";
import { MousePointer2 } from "lucide-react";
import type { EmberVersionView } from "@/ember/api/emberVersions";
import type { CompareSideView } from "@/api/compare";
import { ATTACHMENT_MIME_TYPES } from "@/api/threads";
import { Tip } from "@/components/ui/tooltip";
import { imageAnchor, versionKey, type ImageAnchor, type Point } from "@/ember/lib/emberFeedback";
import { imageType } from "@/ember/lib/emberReview";
import { cn } from "@/lib/utils";
import { Capture } from "./ReviewFile";
import type { Feedback } from "./useFeedback";

interface Props {
  path: string;
  version: EmberVersionView;
  feedback: Feedback;
  current: boolean;
}

type Size = { width: number; height: number };
type Drag = { start: Point; end: Point; pointer?: number };

function clamp(x: number, limit: number) {
  return Math.max(0, Math.min(Math.floor(x), limit - 1));
}

function pixel(e: PointerEvent, size: Size) {
  const box = e.currentTarget.getBoundingClientRect();
  return {
    x: clamp((e.clientX - box.left) * size.width / box.width, size.width),
    y: clamp((e.clientY - box.top) * size.height / box.height, size.height),
  };
}

function Pin({ anchor: a, label, active, reveal, target }: {
  anchor: ImageAnchor; label: string; active: boolean; reveal?: Feedback["reveal"]; target?: string | undefined;
}) {
  const left = String(100 * a.x / a.imageWidth) + "%";
  const top = String(100 * a.y / a.imageHeight) + "%";
  const name = "Show comment " + label;
  return (
    <>
      {a.width > 0 && <span className="pointer-events-none absolute border-2 border-cf-info bg-cf-info/15 ring-1 ring-cf-canvas/80"
        style={{ left, top, width: String(100 * a.width / a.imageWidth) + "%", height: String(100 * a.height / a.imageHeight) + "%" }} />}
      <span ref={active ? reveal : undefined} className={cn("pointer-events-none absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-cf-accent text-caption font-bold text-cf-accent-foreground shadow-md ring-2 ring-cf-canvas",
        active && "z-10 ring-4 ring-cf-warning")} style={{ left, top }}>
        {target ? <Tip label={name}><button type="button" className="pointer-events-auto size-full cursor-pointer rounded-full focus-visible:ring-2 focus-visible:ring-cf-focus"
          aria-label={name} onClick={() => { document.getElementById(target)?.focus(); }}>{label}</button></Tip> : label}
      </span>
    </>
  );
}

function Pins({ path, version, feedback, current, size }: Props & { size: Size }) {
  const [drag, setDrag] = useState<Drag>();
  const help = useId();
  const center = { x: Math.floor(size.width / 2), y: Math.floor(size.height / 2) };
  const begin = current && feedback.begin;
  const position = drag?.end ?? center;
  const arrows: Record<string, [number, number]> = {
    ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1],
  };
  return (
    <>
      {begin && <button type="button" aria-label="Pin comment on screenshot" aria-describedby={help}
        className="group absolute inset-0 cursor-crosshair touch-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-cf-focus"
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const start = pixel(e, size);
          setDrag({ start, end: start, pointer: e.pointerId });
        }}
        onPointerMove={(e) => {
          if (drag?.pointer === e.pointerId) setDrag({ ...drag, end: pixel(e, size) });
        }}
        onPointerUp={(e) => {
          if (!drag || drag.pointer !== e.pointerId) return;
          setDrag(undefined);
          begin(imageAnchor(path, size, drag.start, pixel(e, size)));
        }}
        onLostPointerCapture={() => { setDrag(undefined); }}
        onBlur={() => { setDrag(undefined); }}
        onKeyDown={(e) => {
          const step = arrows[e.key];
          if (e.key === "Escape" && drag) { e.preventDefault(); setDrag(undefined); }
          if (!step || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          const end = {
            x: clamp(position.x + step[0] * (e.altKey ? 1 : Math.ceil(size.width / 50)), size.width),
            y: clamp(position.y + step[1] * (e.altKey ? 1 : Math.ceil(size.height / 50)), size.height),
          };
          setDrag({ start: e.shiftKey ? drag?.start ?? position : end, end });
        }}
        onClick={(e) => {
          if (e.detail !== 0) return;
          begin(imageAnchor(path, size, drag?.start ?? center, position));
          setDrag(undefined);
        }}>
        <span className={drag ? "" : "hidden group-focus-visible:block"} aria-hidden>
          <Pin anchor={imageAnchor(path, size, drag?.start ?? center, position)} label="+" active />
        </span>
        <span id={help} className="sr-only">Move with arrows, Option for one pixel, Shift to extend a region. Press Enter to comment.</span>
        <span className="sr-only" aria-live="polite">{drag && drag.pointer === undefined && String(position.x) + ", " + String(position.y)}</span>
      </button>}
      {Array.from(feedback.marks.values()).map((mark) => mark.source === versionKey(version) && mark.anchor.kind === "image" && mark.anchor.path === path &&
        <Pin key={mark.key} anchor={mark.anchor} label={String(mark.number)} active={feedback.focused === mark} target={feedback.draft?.editor ? undefined : mark.id} reveal={feedback.reveal} />)}
    </>
  );
}

export function FeedbackImage({ side, ...props }: Props & { side: CompareSideView }) {
  const { path, current, feedback, version } = props;
  const supported = ATTACHMENT_MIME_TYPES.includes(imageType(path) ?? "");
  return (
    <div className="group/capture min-w-0 space-y-2">
      <Capture side={side} path={path} label={"v" + String(version.version)}
        overlay={(size) => <Pins {...props} size={size} current={current && supported} />} />
      {current && feedback.begin && side.bytes && !side.truncated && <p className="flex items-center gap-1 text-caption text-cf-text-muted">
        <MousePointer2 className="size-3.5 shrink-0" aria-hidden />
        {supported ? <>
          <span className="group-has-[button:focus-visible]/capture:hidden">Click to pin a comment or drag a region.</span>
          <span className="hidden group-has-[button:focus-visible]/capture:inline">Move with arrows, hold Shift to extend, then press Enter.</span>
        </> : "This image format can’t be attached to feedback."}
      </p>}
    </div>
  );
}

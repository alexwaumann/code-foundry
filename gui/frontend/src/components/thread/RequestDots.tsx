import { useLayoutEffect, useRef } from "react";
import { ChevronLeft, ChevronRight, CircleCheck } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { requestLine } from "@/lib/needsAsk";
import type { RequestSteps } from "./useRequestSteps";

export function RequestDots({ steps }: { steps: RequestSteps }) {
  const { ids, current, slots, go, move } = steps;
  const at = current ? ids.indexOf(current) : -1;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    const dot = el?.querySelector<HTMLButtonElement>("[aria-current]");
    if (el && dot && el.scrollWidth > el.clientWidth) el.scrollLeft = dot.offsetLeft - (el.clientWidth - dot.offsetWidth) / 2;
  }, [current, slots]);
  if (slots.length < 2) return null;
  return (
    <div className="request-steps" role="group" aria-label="Requests" data-testid="needs-stepper">
      <Tip label="Previous request">
        <button type="button" aria-label="Previous request" data-testid="needs-stepper-prev" disabled={at <= 0} onClick={() => { move(-1); }}>
          <ChevronLeft aria-hidden />
        </button>
      </Tip>
      <div className="request-dots" ref={list}>
        {slots.map((p, index) => {
          const done = !ids.includes(p.requestId);
          const selected = current === p.requestId;
          const label = requestLine(p).text;
          return (
            <Tip key={p.requestId} label={selected ? null : label}>
              <button
                type="button"
                data-testid="needs-stepper-dot"
                data-request-id={p.requestId}
                aria-label={`${String(index + 1)} of ${String(slots.length)} · ${label}${done ? " · Resolved" : ""}`}
                aria-current={selected || undefined}
                disabled={done}
                onClick={() => { go(p.requestId); }}
              >
                {done ? <CircleCheck aria-hidden /> : <span />}
              </button>
            </Tip>
          );
        })}
      </div>
      <Tip label="Next request">
        <button type="button" aria-label="Next request" data-testid="needs-stepper-next" disabled={at < 0 || at >= ids.length - 1} onClick={() => { move(1); }}>
          <ChevronRight aria-hidden />
        </button>
      </Tip>
    </div>
  );
}

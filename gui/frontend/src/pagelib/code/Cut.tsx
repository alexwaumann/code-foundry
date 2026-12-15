import { useEffect, useRef, useState, type ReactNode } from "react";

const DELAY_MS = 500;
const WIDTH = 320;

/** Something whose text can be cut off; all of it is then told on hover. The app's own tooltip (components/ui/tooltip.tsx) would split ui.js. */
export function Cut({ label, className, children }: { label: string; className: string; children: ReactNode }) {
  const [at, setAt] = useState<{ left: number; bottom: number } | null>(null);
  const timer = useRef(0);
  const close = () => {
    clearTimeout(timer.current);
    setAt(null);
  };
  useEffect(() => () => { clearTimeout(timer.current); }, []);
  const enter = ({ currentTarget: el }: React.PointerEvent<HTMLElement>) => {
    close();
    timer.current = window.setTimeout(() => {
      if (![el, ...el.querySelectorAll("*")].some((part) => part.scrollWidth > part.clientWidth)) return;
      const box = el.getBoundingClientRect();
      setAt({ left: Math.max(4, Math.min(box.left, innerWidth - WIDTH - 4)), bottom: box.bottom + 4 });
    }, DELAY_MS);
  };
  return (
    <>
      <span className={className} onPointerEnter={enter} onPointerLeave={close} onPointerDown={close}>{children}</span>
      {/* A popover is above the box that scrolls, which would cut it off too. */}
      {at && <span ref={(el) => { el?.showPopover(); }} popover="manual" role="tooltip" className="pointer-events-none fixed inset-auto m-0 max-w-80 rounded-lg border border-cf-border bg-cf-surface-overlay px-2.5 py-1.5 text-body-sm break-words text-cf-text shadow-lg" style={{ left: at.left, top: at.bottom }}>{label}</span>}
    </>
  );
}

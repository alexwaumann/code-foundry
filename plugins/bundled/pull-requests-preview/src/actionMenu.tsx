import { useEffect, useRef, useState, type ReactNode } from "react";

// Keep ordinary buttons, their tab order, and the trusted click that the
// host checks. A dismissal must never dispatch an action on its own.
export function ActionMenu({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const node = root.current!;
    function outside(e: Event) {
      if (e.target instanceof Node && !node.contains(e.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    node.querySelector<HTMLButtonElement>(".choices button:enabled")?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  function close() {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }
  return <div className="drop" ref={root} onKeyDown={e => {
    if (!open) return;
    if (e.key === "Escape") { e.preventDefault(); close(); }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".choices button:enabled"));
    e.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(current + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  }}>
    <button ref={toggle} className="icon" title={label} aria-label={label} aria-expanded={open}
      onClick={() => setOpen(!open)}>{icon}</button>
    {open && <div role="group" aria-label={label} className="choices" onClick={e => {
      if (e.target instanceof Element && e.target.closest("button:enabled")) close();
    }}>{children}</div>}
  </div>;
}

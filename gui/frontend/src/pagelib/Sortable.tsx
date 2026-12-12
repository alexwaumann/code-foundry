import { useId, useRef, useState, type PointerEvent, type ReactNode } from "react";

export interface SortableProps {
  label: string;
  items: readonly string[];
  getLabel: (key: string) => string;
  renderItem: (key: string) => ReactNode;
  onReorder: (keys: string[]) => void;
  className?: string;
}

interface Drag {
  pointer: number;
  key: string;
  items: readonly string[];
  target: number;
}

/** Controlled vertical list. Drag the handle or use Arrow Up/Down, Home and End. */
export function Sortable({ label, items, getLabel, renderItem, onReorder, className }: SortableProps) {
  const help = useId();
  const list = useRef<HTMLUListElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Drag | null>(null);
  const [announcement, announce] = useState("");
  const unchanged = (d: Drag) => d.items.length === items.length && d.items.every((k, i) => items[i] === k);
  function move(key: string, to: number) {
    const from = items.indexOf(key);
    if (from < 0 || from === to || to < 0 || to >= items.length) return;
    const keys = [...items];
    keys.splice(from, 1);
    keys.splice(to, 0, key);
    onReorder(keys);
    announce(`${getLabel(key)} moved to ${String(to + 1)} of ${String(keys.length)}`);
  }
  function cancel() {
    drag.current = null;
    setPreview(null);
  }
  function point(e: PointerEvent<HTMLButtonElement>, drop: boolean) {
    const d = drag.current;
    const root = list.current;
    if (!d || d.pointer !== e.pointerId || !root) return;
    if (!unchanged(d)) { cancel(); return; }
    const bounds = root.getBoundingClientRect();
    let target = -1;
    if (e.clientX >= bounds.left && e.clientX <= bounds.right && e.clientY >= bounds.top && e.clientY <= bounds.bottom) {
      target = 0;
      for (const row of root.children) {
        if (row === e.currentTarget.parentElement) continue;
        const rect = row.getBoundingClientRect();
        if (e.clientY > rect.top + rect.height / 2) target++;
      }
    }
    if (drop) {
      cancel();
      move(d.key, target);
    } else if (d.target !== target) {
      drag.current = { ...d, target };
      setPreview(drag.current);
    }
  }
  const active = preview && unchanged(preview) ? preview : null;
  return <>
    <span className="sr-only" id={help}>Use the arrow keys, Home or End to reorder. Escape cancels a drag.</span>
    <ul aria-label={label} className={className} ref={list}>
      {items.map((key, i) => {
        const mark = active && active.target === i && active.key !== key;
        const edge = mark && items.indexOf(active.key) < i ? "bottom" : "top";
        return <li key={key} className="flex items-center gap-2" data-moving={active?.key === key || undefined}
          style={mark ? { boxShadow: `inset 0 ${edge === "bottom" ? "-" : ""}2px var(--cf-accent)` } : undefined}>
          <button type="button" aria-label={`Move ${getLabel(key)}`} aria-describedby={help} disabled={items.length < 2}
            className="shrink-0 rounded-sm text-cf-text-muted" style={{ touchAction: "none", cursor: "grab", padding: "6px 4px" }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && drag.current) { e.preventDefault(); cancel(); return; }
              const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: items.length - 1 }[e.key];
              if (to === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
              e.preventDefault();
              cancel();
              move(key, to);
              e.currentTarget.focus();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || drag.current) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              e.currentTarget.focus();
              drag.current = { pointer: e.pointerId, key, target: i, items };
              setPreview(drag.current);
            }}
            onPointerMove={(e) => { point(e, false); }}
            onPointerUp={(e) => { point(e, true); }}
            onPointerCancel={cancel} onLostPointerCapture={cancel}>
            <svg width="12" height="16" fill="currentColor" aria-hidden="true">
              {[4, 8, 12].map(y => <g key={y}><circle cx="4" cy={y} r="1.2" /><circle cx="8" cy={y} r="1.2" /></g>)}
            </svg>
          </button>
          {renderItem(key)}
        </li>;
      })}
    </ul>
    <span role="status" className="sr-only">{announcement}</span>
  </>;
}

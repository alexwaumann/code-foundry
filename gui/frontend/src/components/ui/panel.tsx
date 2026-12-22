import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Compact panel navigation. The parent owns the panel content and its lifetime. */
export function SegmentedTabs<T extends string>({ label, items, value, onChange, className }: {
  label: string;
  items: readonly {
    id: T;
    label: string;
    /** @internal */
    testId?: string;
  }[];
  value: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn("flex w-fit shrink-0 items-center gap-0.5 rounded-lg bg-cf-surface-sunken/60 p-0.5 dark:bg-cf-surface-sunken/40", className)}>
      {items.map((item, index) => (
        <button key={item.id} type="button" role="tab" aria-selected={item.id === value} tabIndex={item.id === value ? 0 : -1}
          data-testid={item.testId} className={cn(
            "h-6 rounded-md px-2.5 text-body-sm outline-none focus-visible:ring-1 focus-visible:ring-cf-focus @max-[340px]:px-2",
            item.id === value ? "bg-cf-surface text-cf-text shadow-xs dark:bg-cf-control-hover" : "text-cf-text-muted hover:text-cf-text",
          )}
          onClick={() => { onChange(item.id); }}
          onKeyDown={event => {
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            const n = items.length;
            const next = event.key === "Home" ? 0 : event.key === "End" ? n - 1 :
              event.key === "ArrowLeft" ? (index + n - 1) % n : event.key === "ArrowRight" ? (index + 1) % n : -1;
            const target = items[next];
            if (!target) return;
            event.preventDefault();
            event.stopPropagation();
            const el = event.currentTarget.parentElement?.children[next];
            if (el instanceof HTMLElement) el.focus();
            onChange(target.id);
          }}
        >{item.label}</button>
      ))}
    </div>
  );
}

/** A metadata label and value in a query container. At 680px the label stacks above the value. */
export function MetadataField({ label, children, className, ...own }: {
  label: string; children: ReactNode; className?: string;
  /** @internal */
  testId?: string;
}) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2 @min-[680px]:flex-col @min-[680px]:items-stretch @min-[680px]:gap-1.5", className)} data-testid={own.testId}>
      <span className="shrink-0 text-caption text-cf-text-muted">{label}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-body-sm text-cf-text">{children}</div>
    </div>
  );
}

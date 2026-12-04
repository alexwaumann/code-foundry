import { cn } from "@/lib/utils";

/**
 * cmd+1..9's number on a sidebar row or rail icon while cmd is held alone (keys/jumpHold.ts,
 * jumpHints.ts; docs/notes/sidebar-jump-numbers.md): a 22px tile in the theme's accent tint with
 * the bare digit. No animation: it shows and goes at once. It never takes the pointer (cmd+click
 * selects rows) and is not read out.
 *
 * On a row (`under`, the row's own fill) it sits on an opaque layer of the sidebar and that fill,
 * so a long title running under it never shows through the tint; on a rail icon, whose glyph is
 * hidden, the tint alone.
 */
export function JumpHint({ n, under, className }: { n: number; under?: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("pointer-events-none absolute flex size-5.5 items-center justify-center overflow-hidden rounded-md", under !== undefined && "bg-cf-sidebar", className)}
      data-testid="jump-hint"
      data-n={n}
    >
      {under !== undefined && <span className={cn("absolute inset-0", under)} />}
      <span className="absolute inset-0 bg-cf-accent-surface" />
      <span className="relative text-body-sm font-semibold text-cf-accent-surface-foreground tabular-nums">{n}</span>
    </span>
  );
}

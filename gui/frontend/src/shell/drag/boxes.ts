/** Boxes the drag layer hit-tests (components/shell/ShellDnd.tsx), in viewport px. */

/** A box in viewport px. */
export interface ClientBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The part of `box` inside `to`; null when none is. A space tab scrolled partly or wholly out of
 * the top bar's strip is a target only where it shows.
 */
export function clipBox(box: ClientBox, to: ClientBox): ClientBox | null {
  const out = { left: Math.max(box.left, to.left), top: Math.max(box.top, to.top), right: Math.min(box.right, to.right), bottom: Math.min(box.bottom, to.bottom) };
  return out.right > out.left && out.bottom > out.top ? out : null;
}

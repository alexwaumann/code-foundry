import type { KeyboardEvent } from "react";
import { keepInView } from "./stripScroll";

/**
 * Manual tab activation. Move only the keyboard, leaving Enter and Space to the
 * tab. Listen on the scroll container so only that strip moves. Inline rename
 * fields, menu portals and controls beside the tabs keep their own keys.
 */
export function onStripKeyDown(e: KeyboardEvent<HTMLElement>): void {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
  const strip = e.currentTarget;
  if (!(e.target instanceof HTMLElement) || !strip.contains(e.target)) return;
  const vertical = strip.closest('[role="tablist"]')?.getAttribute("aria-orientation") === "vertical";
  const next = vertical ? "ArrowDown" : "ArrowRight";
  const prev = vertical ? "ArrowUp" : "ArrowLeft";
  if (e.key !== next && e.key !== prev && e.key !== "Home" && e.key !== "End") return;
  // A pane tab's close button is a sibling in the same presentation wrapper.
  if (!e.target.matches('button, [role="tab"]')) return;
  const from = e.target.matches('[role="tab"]') ? e.target : e.target.closest('[role="presentation"]')?.querySelector('[role="tab"]');
  if (!from) return;
  const tabs = Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"]'));
  const i = tabs.findIndex((t) => t === from);
  if (i < 0) return;
  const offset = e.key === next ? 1 : -1;
  const index = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + offset + tabs.length) % tabs.length;
  const tab = tabs[index];
  if (!tab) return;
  e.preventDefault();
  e.stopPropagation();
  tab.focus({ preventScroll: true });
  const wrapper = tab.parentElement;
  keepInView(strip, wrapper?.matches('[role="presentation"]') ? wrapper : tab, vertical);
}

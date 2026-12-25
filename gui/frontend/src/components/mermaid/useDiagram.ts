import { useEffect, useMemo, useState } from "react";
import { MAX_DIAGRAM_CHARS } from "./diagramInfo";
import { diagramThemeOf, type DiagramPalette, type DiagramTheme } from "./mermaidTheme";
import type { RenderedDiagram } from "./types";

/**
 * Drawing a diagram with Mermaid, for the app (useMermaid, in its active theme) and for a page
 * (pagelib/Mermaid.tsx, in the slots on its root): one copy, with nothing of the app's stores in
 * it, so that the page library can carry it.
 */

/**
 * Renders made, by theme and text, so a view that mounts again (Diagram → Source → Diagram,
 * a markdown file read again) shows its diagram at once instead of drawing it again. A
 * render is a few KB of markup; the oldest go past the cap.
 */
const cache = new Map<string, RenderedDiagram>();
const CACHE_MAX = 32;

function remember(key: string, r: RenderedDiagram): void {
  cache.delete(key);
  cache.set(key, r);
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** For tests: forget every render. */
export function clearDiagramCache(): void {
  cache.clear();
}

/** A palette's look for Mermaid and the key its renders are cached under; or why it has none. */
export type DiagramLook = { readonly look: DiagramTheme; readonly key: string } | { readonly error: string };

const looks = new WeakMap<DiagramPalette, DiagramLook>();

/** A palette's look, once per palette object (a theme whose colours change is a new object). */
export function lookOf(palette: DiagramPalette): DiagramLook {
  let e = looks.get(palette);
  if (!e) {
    try {
      const look = diagramThemeOf(palette);
      e = { look, key: JSON.stringify(look) };
    } catch (err) {
      e = { error: `The theme cannot draw a diagram: ${err instanceof Error ? err.message : String(err)}.` };
    }
    looks.set(palette, e);
  }
  return e;
}

/** What a diagram's text is before Mermaid sees it: nothing to draw, or more than Mermaid draws. */
export function precheck(source: string): RenderedDiagram | null {
  if (source.trim() === "") return { ok: false, message: "The diagram is empty." };
  if (source.length > MAX_DIAGRAM_CHARS) return { ok: false, message: `The diagram is ${String(Math.ceil(source.length / 1000))}K characters; Mermaid draws up to ${String(MAX_DIAGRAM_CHARS / 1000)}K.` };
  return null;
}

export interface MermaidState {
  /** The latest finished render: null until the first one ends. While the text or theme changes it stays the last one, so nothing blinks. */
  readonly result: RenderedDiagram | null;
  /** A render for the current text and theme is still running. */
  readonly pending: boolean;
}

/**
 * Draws `source` with Mermaid in `look`, again when either changes. The library loads on the
 * first call (render.ts is its own chunk, in the app and in the page library).
 */
export function useDiagram(source: string, drawn: DiagramLook): MermaidState {
  const look = "look" in drawn ? drawn.look : null;
  const key = "look" in drawn ? `${drawn.key}\u0000${source}` : "";
  const failed = "error" in drawn ? drawn.error : null;
  const early = useMemo<RenderedDiagram | null>(() => (failed !== null ? { ok: false, message: failed } : precheck(source)), [failed, source]);
  const [done, setDone] = useState<{ key: string; result: RenderedDiagram } | null>(() => {
    const hit = cache.get(key);
    return hit ? { key, result: hit } : null;
  });
  const current = early ?? (done?.key === key ? done.result : cache.get(key));
  useEffect(() => {
    if (early || !look || cache.has(key)) return;
    let live = true;
    void import("./render")
      .then((m) => m.renderDiagram(source, look))
      .then(
        // A render's outcome is the text's: kept. The library failing to load (or to run) is
        // not, so the next mount tries again.
        (result) => {
          remember(key, result);
          return result;
        },
        (e: unknown): RenderedDiagram => ({ ok: false, message: `Mermaid did not load: ${e instanceof Error ? e.message : String(e)}` }),
      )
      .then((result) => {
        if (live) setDone({ key, result });
      });
    return () => {
      live = false;
    };
  }, [early, key, source, look]);
  return { result: current ?? done?.result ?? null, pending: current === undefined };
}

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import type { PageHandle } from "@/components/page/NativePage";
import { focusOwnPane } from "@/components/page/frameInput";
import { PageFindBar } from "./PageFindBar";
import { pageCommand } from "@/keys/bindings";
import { chordFromEvent, normalizeChord, pressesOf } from "@/keys/chord";
import { useCommandsStore } from "@/stores/commands";
import {
  actOnPageFind, closePageFind, notePageKeyboard, registerPageFindHost, setPageFound, usePageFindStore,
  type PageFindAction, type PageFound,
} from "@/stores/pageFind";

const ACTIONS: Readonly<Record<string, PageFindAction>> = { "page.find": "open", "page.find.next": "next", "page.find.previous": "previous" };
/** What a chord pressed in a page does to its find bar, if anything. */
function findAction(init: KeyboardEventInit): PageFindAction | undefined {
  const name = chordFromEvent({ key: init.key ?? "", code: init.code ?? "", metaKey: !!init.metaKey, ctrlKey: !!init.ctrlKey, altKey: !!init.altKey, shiftKey: !!init.shiftKey });
  return name === null ? undefined : ACTIONS[pageCommand(name)?.name ?? ""];
}
/** As in the page (internal/preview/find.js), which is not to be trusted with it. */
const MAX_MATCHES = 10_000;
/** How long the last count stands for a query that the page has not answered. */
const STALE_MS = 300;

/** What the bar needs of the view. `document` is another object for each document. */
export type PageFindPort = Pick<PageHandle, "post" | "focusShell" | "focusPage"> & { document: object };

/** The documents that were last told to search. One may go on to show another tab, whose bar is closed. */
const searching = new WeakSet();
/** Those that have keys to leave to the app. */
const keyed = new WeakSet();

/** The page's answer to the query with this number, if it is one. */
function foundOf(msg: Record<string, unknown>, id: number): Omit<PageFound, "answered"> | null {
  const { index, total, capped } = msg;
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);
  if (msg.id !== id || !count(index) || !count(total) || total < 0 || total > MAX_MATCHES || index < -1 || index >= total || typeof capped !== "boolean") return null;
  return { index, total, capped };
}

/**
 * ⌘F in a page of a plugin, a self-contained one or any HTML page, for the view that has its document.
 * The bar and its keys are the app's, the search is the page's own (internal/preview/find.js). `port` is
 * the document once it shows its target, `box` what holds the page.
 */
export function usePageFind({ id, fills, port, box, paneId, on }: {
  /** The page's tab, or an id of its own. */
  id: string;
  /** It is all of its tab, whose header is then its place too. */
  fills: boolean;
  port: PageFindPort | null;
  box: RefObject<HTMLElement | null>;
  paneId: string | null;
  /** On screen, and not for a picture. */
  on: boolean;
}): { bar: ReactNode; entered: () => void; hear: (msg: Record<string, unknown>) => boolean; takes: (init: KeyboardEventInit) => boolean; chord: (init: KeyboardEventInit) => boolean } {
  const query = usePageFindStore((s) => s.byPage[id]?.query ?? null);
  const commands = useCommandsStore((s) => s.commands);
  const keys = useMemo(() => JSON.stringify(commands.filter((c) => c.name in ACTIONS).flatMap((c) => c.keybindings.flatMap((k) => {
    const chord = normalizeChord(k);
    // A command's chord runs only where it wins over others of the same.
    return chord !== null && pageCommand(chord) ? (pressesOf(chord) ?? []) : [];
  }))), [commands]);
  const asked = useRef(0);
  const answer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (!port) return;
    const none = keys === "[]";
    if (none && !keyed.has(port.document)) return;
    if (none) keyed.delete(port.document);
    else keyed.add(port.document);
    port.post({ type: "cf:view:findKeys", keys: JSON.parse(keys) as unknown }, "*");
  }, [port, keys]);
  useEffect(() => {
    if (!port) return;
    if (query === null) {
      if (searching.delete(port.document)) port.post({ type: "cf:view:findEnd" }, "*");
      return;
    }
    searching.add(port.document);
    port.post({ type: "cf:view:find", id: ++asked.current, query }, "*");
    answer.current = setTimeout(() => { setPageFound(id, null); }, STALE_MS);
    return () => { clearTimeout(answer.current); };
  }, [port, query, id]);

  const step = useEffectEvent((dir: 1 | -1) => {
    if (port && query !== null) port.post({ type: "cf:view:find", id: asked.current, query, step: dir }, "*");
  });
  useLayoutEffect(() => {
    const root = fills ? (box.current?.closest<HTMLElement>("section[data-pane-id]") ?? box.current) : box.current;
    if (!on || !port || !root) return;
    return registerPageFindHost(id, {
      root,
      paneId,
      step: (dir) => { step(dir); },
      opened: () => { port.focusShell(); },
      finish: () => {
        port.post({ type: "cf:view:findEnd", select: true }, "*");
        port.focusPage();
      },
    });
  }, [on, port, id, fills, box, paneId]);
  useEffect(() => fills ? undefined : () => { closePageFind(id); }, [fills, id]);

  return {
    bar: query !== null && <PageFindBar id={id} query={query} />,
    entered: () => { notePageKeyboard(id); },
    hear: (msg) => {
      if (msg.type !== "cf:view:found") return false;
      const found = foundOf(msg, asked.current);
      if (found) {
        clearTimeout(answer.current);
        setPageFound(id, found);
      }
      return true;
    },
    /** Whether `chord` would act on the bar (chord), with nothing done. */
    takes: (init) => findAction(init) !== undefined,
    // Pressed in the page, where the user is: it acts on this page, whichever others are there.
    // Steps leave the keyboard where it is, so holding the key steps on.
    chord: (init) => {
      const action = findAction(init);
      if (!action) return false;
      notePageKeyboard(id);
      focusOwnPane(paneId);
      actOnPageFind(id, action);
      return true;
    },
  };
}

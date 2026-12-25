/**
 * The artifacts, for the composer's artifact tags (their names in tags and bubbles, the `@`
 * card's Artifacts group): artifact.list's watch, one stream for everything that shows them, held
 * while one does. The list is the newest 200, so a tag of an older one looks it up by its id, and
 * says it is not found only when the daemon says so.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { getArtifact, watchArtifacts, type ArtifactView } from "@/api/artifacts";
import { invalidateOnTransportError } from "@/api/endpoint";
import { runStream } from "@/api/stream";

interface ArtifactsSlice {
  /** The newest, the latest change first; null before the daemon's first value. */
  list: readonly ArtifactView[] | null;
  /** Those that a tag names and the list does not have, read by id: null, the daemon has none. */
  byId: Readonly<Record<string, ArtifactView | null>>;
}

export const useArtifactsStore = create<ArtifactsSlice>()(() => ({ list: null, byId: {} }));

const NONE: readonly ArtifactView[] = [];

let holders = 0;
let stopWatch: (() => void) | null = null;
/** The ids being read, so that one tag shown many times reads its artifact once. */
const reading = new Set<string>();

function hold(): () => void {
  holders++;
  stopWatch ??= runStream<ArtifactView[]>({
    open: (signal) => watchArtifacts(signal),
    onEvent: (list) => {
      useArtifactsStore.setState({ list });
      // What was read by id may have changed too (a title, or it went): read those again.
      for (const id of Object.keys(useArtifactsStore.getState().byId)) if (!list.some((a) => a.id === id)) lookUp(id);
    },
    onError: invalidateOnTransportError,
  });
  return () => {
    holders--;
    // After StrictMode's second mount, which would otherwise stop and start the stream.
    queueMicrotask(() => {
      if (holders > 0) return;
      stopWatch?.();
      stopWatch = null;
      useArtifactsStore.setState({ list: null, byId: {} });
    });
  };
}

/** Reads the artifact id by itself. A read that fails leaves what was known. */
function lookUp(id: string): void {
  if (reading.has(id)) return;
  reading.add(id);
  void getArtifact(id)
    .then((a) => {
      if (stopWatch) useArtifactsStore.setState((s) => ({ byId: { ...s.byId, [id]: a } }));
    })
    .catch(() => {})
    .finally(() => reading.delete(id));
}

/** The artifacts while watch is true: none until they are read. */
export function useArtifacts(watch: boolean): readonly ArtifactView[] {
  useEffect(() => (watch ? hold() : undefined), [watch]);
  return useArtifactsStore((s) => (watch ? (s.list ?? NONE) : NONE));
}

/** The artifact of that id: null when the daemon has none, undefined before that is known. */
export function useArtifact(id: string): ArtifactView | null | undefined {
  useEffect(() => hold(), []);
  const listed = useArtifactsStore((s) => (s.list ? (s.list.find((a) => a.id === id) ?? null) : undefined));
  const read = useArtifactsStore((s) => s.byId[id]);
  // Past the newest the list has: read by itself, once.
  useEffect(() => {
    if (listed === null && read === undefined) lookUp(id);
  }, [id, listed, read]);
  return listed ?? (listed === null ? read : undefined);
}

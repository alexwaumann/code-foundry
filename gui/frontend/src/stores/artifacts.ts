import { useEffect } from "react";
import { listArtifacts, type ArtifactView } from "@/api/artifacts";
import { createResource } from "./resource";

/**
 * The artifacts, for the composer's artifact tags (their names in tags and bubbles, the `@`
 * card's Artifacts group). One read of the list, made again each time something starts to show
 * it after nothing did: the daemon tells the window of no change to them.
 */
const ALL = "all";

export const artifactsResource = createResource((_key, signal) => listArtifacts(signal), { maxIdle: 1 });

const NONE: readonly ArtifactView[] = [];

/** The artifacts while watch is true: none until they are read. */
export function useArtifacts(watch: boolean): readonly ArtifactView[] {
  useEffect(() => (watch ? artifactsResource.watch(ALL) : undefined), [watch]);
  return artifactsResource.store((s) => (watch ? (s.entries[ALL]?.data ?? NONE) : NONE));
}

/** The artifact of that id, null when the list is read and has none, undefined before. */
export function useArtifact(id: string): ArtifactView | null | undefined {
  useEffect(() => artifactsResource.watch(ALL), []);
  return artifactsResource.store((s) => {
    const list = s.entries[ALL]?.data;
    return list ? (list.find((a) => a.id === id) ?? null) : undefined;
  });
}

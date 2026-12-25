/**
 * An artifact's tag in the composer: `[Usage](cf-artifact://a-0123456789ab)`, a named tag
 * (lib/namedTags.ts) whose label is the artifact's title when it was inserted. Claude gets
 * `[Artifact "<title>" (id <id>)]`, which the daemon completes with its file, its current
 * version and the other threads that link it, and sending it links the artifact to the thread
 * (internal/store/thread artifactrefs.go).
 */
import { namedTagLabel, registerNamedTag } from "./namedTags";

declare module "./namedTags" {
  interface NamedTagKinds {
    artifact: true;
  }
}

export const ARTIFACT_SCHEME = "cf-artifact://";

registerNamedTag({
  kind: "artifact",
  scheme: ARTIFACT_SCHEME,
  noun: "artifact",
  projection: (label, id) => `[Artifact "${namedTagLabel(label, id)}" (id ${id})]`,
});

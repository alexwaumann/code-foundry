/**
 * An artifact's tag in a message (src/lib/artifactTag.ts): sending it links the artifact to the
 * thread, as the user's, unless the thread may not know of it (internal/store/thread
 * artifactrefs.go; artifactsKept.ts). The mock leaves Claude's text as it is: it completes no
 * reference, of a thread or of an artifact.
 */
import { artifactsKept } from "./artifactsKept";
import type { World } from "./world";

const TAG = /\[[^[\]\n]*\]\(cf-artifact:\/\/([A-Za-z0-9_-]{1,64})\)/g;

export function linkArtifactTags(world: World, thread: string, composerText: string): void {
  const kept = artifactsKept(world, { thread });
  for (const [, id = ""] of composerText.matchAll(TAG)) {
    try {
      if (kept?.kept(world.artifacts.get(id))) continue;
      world.artifacts.link(id, thread, "user", true);
    } catch {
      // Not found: the daemon says so to Claude, and links nothing.
    }
  }
}

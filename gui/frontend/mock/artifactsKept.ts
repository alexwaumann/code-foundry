/**
 * Ember's artifacts are Ember's (internal/store/artifact private.go, internal/command
 * artifacts_kept.go): one that only Ember's thread links, and that nobody saved, is for Ember, the
 * window and the user's own terminal. Another thread, a page or a plugin is answered for it as for
 * an artifact that does not exist, and is not shown Ember among the links of any other.
 */
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { MockArtifact } from "./artifacts";
import { askerOf, keptFromChat, type ChatAsker } from "./emberChatKept";
import { CommandError } from "./errors";
import type { World } from "./world";

/** What who may know of the artifacts, or undefined when it is everything (the user, Ember). */
export interface ArtifactsKept {
  /** artifact.KeptFrom. */
  kept: (a: MockArtifact) => boolean;
  /** artifact.Shown: without Ember's links, and its name on the versions that its turns made. */
  shown: (a: MockArtifact) => MockArtifact;
  /** Refuses an artifact that is kept, as one that is not there. */
  check: (id: string) => void;
  /** Refuses files of an artifact that is kept, as files that are not there. */
  checkFiles: (files: string[]) => void;
}

export function artifactsKept(world: World, by: ChatAsker): ArtifactsKept | undefined {
  const chat = keptFromChat(world, by);
  if (!chat) return undefined;
  const live = (a: MockArtifact) => a.links.filter((l) => !l.off);
  const kept = (a: MockArtifact) => !a.saved && live(a).length > 0 && live(a).every((l) => l.threadId === chat);
  const notFound = (why: string) => new CommandError("notfound", `not found: ${why}`);
  return {
    kept,
    shown: (a) => {
      if (!a.links.some((l) => l.threadId === chat) && !(a.versions ?? []).some((v) => v.threadId === chat)) return a;
      return {
        ...a,
        links: a.links.filter((l) => l.threadId !== chat),
        ...(a.versions && { versions: a.versions.map((v) => (v.threadId === chat ? { ...v, threadId: "" } : v)) }),
      };
    },
    check: (id) => {
      let a: MockArtifact | undefined;
      try { a = world.artifacts.get(id); } catch { return; } // fails as it does without the rule
      if (kept(a)) throw notFound(`no artifact ${id}`);
    },
    checkFiles: (files) => {
      for (const f of files) if (world.artifacts.find(f).some(kept)) throw notFound(`no file at ${f}`);
    },
  };
}

/** artifactsKept for the caller of a command. */
export const artifactsKeptFor = (world: World, ctx: UiContext | undefined) => artifactsKept(world, askerOf(ctx));

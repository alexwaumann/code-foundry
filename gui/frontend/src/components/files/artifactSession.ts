import {
  getArtifactRequest, readArtifactReview, validPermissionRequest,
  type ArtifactDocument, type PermissionReview, type RequestedPermission,
} from "@/api/artifactPermissions";
import type { ThreadPrompt } from "@/components/plugin/prWindowAction";
import { getUiContext } from "@/stores/context";
import { runCommandForResult } from "@/stores/commands";
import { pageAnswered, pageChanges, usePageAnswers } from "@/stores/pageAnswers";
import { ArtifactResources } from "./artifactResources";
import type { PageHandle } from "./NativePage";

type Choice = "allow" | "deny" | "refresh" | "cancelled";
export interface ArtifactPrompt {
  groups: readonly RequestedPermission[];
  answer: (choice: Choice) => void;
}

// Only one host prompt at a time, even across split panes. Read the review
// *after* taking the turn. An earlier window may have answered the batch.
let next = Promise.resolve();
const cancelled = { ok: false, reason: "cancelled", error: "Permission request cancelled" };
const failed = { ok: false, reason: "failed", error: "Could not verify permissions. Reload this artifact and try again." };

function decisions({ groups }: PermissionReview) {
  return Object.fromEntries(groups.filter(g => g.decision !== "ask").map(g => [g.name, g.decision]));
}

/** One session per native document. No paths, identities, descriptions,
 * permission answers or revision tokens come from artifact JavaScript. */
export class ArtifactSession {
  readonly resources: ArtifactResources;
  private readonly stop: () => void;
  private readonly requested = new Set<string>();
  private reported: Record<string, string> = {};
  private closed = false;
  private foreground = new AbortController();
  private paused = false;
  private refresh: AbortController | undefined;
  private prompt: ArtifactPrompt | undefined;
  private busy = false;
  private dismissed = false;
  private isClosed() { return this.closed; }

  constructor(
    private readonly identity: ArtifactDocument,
    readonly port: PageHandle,
    private readonly show: (prompt: ArtifactPrompt | null) => void,
    askThread?: ThreadPrompt,
    private readonly background?: (allowed: boolean) => void,
  ) {
    this.resources = new ArtifactResources(identity, port, () => { void this.update(); }, askThread);
    this.stop = usePageAnswers.subscribe((state, previous) => {
      if (pageChanges(state, identity.path, []) === pageChanges(previous, identity.path, [])) return;
      this.prompt?.answer("refresh");
      void this.update();
    });
  }

  setHidden(hidden: boolean, active?: boolean) {
    if (hidden && !this.foreground.signal.aborted) {
      this.foreground.abort();
      this.prompt?.answer("cancelled");
    } else if (!hidden && this.foreground.signal.aborted) {
      this.foreground = new AbortController();
    }
    // Losing a slot or permission must never restart the ordinary grace.
    if (!hidden || active) this.paused = false;
    else if (active === false) this.paused = true;
    this.resources.setHidden(hidden, this.paused ? false : active);
  }

  private setAccess(group: string, allowed: boolean) {
    if (group === "background.active") {
      if (!allowed && this.reported[group] === "allow" && this.foreground.signal.aborted) this.setHidden(true, false);
      this.background?.(allowed);
    } else {
      this.resources.setAccess(group, allowed);
    }
  }

  close() {
    this.foreground.abort();
    this.stop();
    this.resources.close();
    this.closed = true;
    this.refresh?.abort();
    this.prompt?.answer("cancelled");
  }

  private async update() {
    if (this.isClosed()) return;
    const groups = new Set(this.requested);
    for (const group of this.resources.activeGroups) groups.add(group);
    if (!groups.size) return;
    this.refresh?.abort();
    const controller = this.refresh = new AbortController();
    let current: Record<string, string> = {};
    try {
      current = decisions(await getArtifactRequest(this.identity, [...groups], getUiContext(), controller.signal));
    } catch {
      // A lost connection, missing file or changed edition invalidates the
      // last reported decisions. Never send those of the replacing file.
    }
    if (controller.signal.aborted) return;
    for (const group of groups) this.setAccess(group, current[group] === "allow");
    // A denied watch can trigger a recheck on its own. Never notify a
    // listener twice for the same answers or a retry can feed back into it.
    const changed = [...this.requested].some(name => groups.has(name) && current[name] !== this.reported[name]);
    if (!changed) return;
    const answers: Record<string, string> = {};
    for (const name of this.requested) {
      const value = groups.has(name) ? current[name] : this.reported[name];
      if (value) answers[name] = value;
    }
    this.reported = answers;
    this.port.post({ type: "cf:view:permissions", decisions: answers }, "*");
  }

  request(id: unknown, groups: unknown) {
    if (this.isClosed() || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return;
    const reply = (result: object) => {
      if (!this.isClosed()) this.port.post({ type: "cf:view:response", id, result }, "*");
    };
    const { signal } = this.foreground;
    if (signal.aborted) {
      reply(cancelled);
      return;
    }
    if (this.busy || !validPermissionRequest(groups)) {
      reply(failed);
      return;
    }
    this.busy = true;
    next = next.then(async () => {
      try {
        if (!this.isClosed()) reply(await this.review(groups, signal));
      } catch {
        reply(signal.aborted ? cancelled : failed);
      } finally {
        this.busy = false;
      }
    });
  }

  private async review(groups: string[], signal: AbortSignal): Promise<object> {
    const { path, artifactId } = this.identity;
    for (;;) {
      signal.throwIfAborted();
      const before = pageChanges(usePageAnswers.getState(), path, []);
      let review = await getArtifactRequest(this.identity, groups, getUiContext(), signal);
      signal.throwIfAborted();
      if (before !== pageChanges(usePageAnswers.getState(), path, [])) continue;
      const unanswered = review.groups.filter(g => g.decision === "ask");
      if (unanswered.length) {
        if (this.dismissed) return cancelled;
        const choice = await this.ask(unanswered);
        if (signal.aborted) return cancelled;
        if (choice === "cancelled") {
          this.dismissed = true;
          return cancelled;
        }
        if (choice === "refresh") continue;
        // Save only the groups displayed in the prompt, using the exact
        // review that produced it. Never replay a failed or stale click.
        const saved = await runCommandForResult("page.permissions.set", {
          path, artifact: artifactId, revision: review.revision,
          [choice]: unanswered.map(g => g.name).join("\n"),
        }, { inView: true, expected: () => true });
        if (!saved) return failed;
        pageAnswered(path);
        review = readArtifactReview(saved.resultJson, this.identity, groups);
        if (review.groups.some(g => g.decision === "ask")) return failed;
      }
      for (const name of groups) this.requested.add(name);
      const data = decisions(review);
      if (!this.isClosed()) for (const group of groups) this.setAccess(group, data[group] === "allow");
      this.reported = { ...this.reported, ...data };
      return { ok: true, data };
    }
  }

  private ask(groups: RequestedPermission[]): Promise<Choice> {
    return new Promise(resolve => {
      const prompt: ArtifactPrompt = { groups, answer: choice => {
        if (prompt !== this.prompt) return;
        this.prompt = undefined;
        this.show(null);
        resolve(choice);
      } };
      this.prompt = prompt;
      this.port.focusShell();
      this.show(prompt);
    });
  }
}

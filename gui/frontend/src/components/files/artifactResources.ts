import type { ArtifactDocument } from "@/api/artifactPermissions";
import { artifactAccessLost, artifactWatchUnavailable, readArtifactResource, watchArtifactResource, type ArtifactQuery, type ArtifactResult } from "@/api/artifactResources";
import { errorMessage, runStream } from "@/api/stream";
import type { PageHandle } from "./NativePage";

// These are supported names, never authorization. The daemon resolves
// each against the shared capability catalog and the current document.
export const artifactReads = ["pr.viewer", "pr.dashboard", "pr.branch", "pr.detail", "pr.reviewers", "pr.diff", "pr.file"];
const revoked = { ok: false, error: "Pull request access is unavailable. Check Permissions.", revoked: true };
type Subscription = { query: ArtifactQuery; stop?: () => void };

/** Owned by one mounted native document. Keep subscription intent when
 * access is revoked so a regrant starts a fresh watch with no old data. */
export class ArtifactResources {
  private readonly pending = new Map<number, AbortController>();
  private readonly watches = new Map<number, Subscription>();

  constructor(private readonly identity: ArtifactDocument, private readonly port: PageHandle, private readonly recheck: () => void) {}

  get active() {
    return this.pending.size > 0 || this.watches.size > 0;
  }

  private respond(id: number, watch: boolean, result: object) {
    this.port.post({ type: watch ? "cf:view:resource" : "cf:view:response", id, result }, "*");
  }

  receive(msg: Record<string, unknown>) {
    const { id, command, args, type } = msg;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return;
    if (type === "cf:view:unwatchResource") {
      this.watches.get(id)?.stop?.();
      this.watches.delete(id);
      return;
    }
    if (type === "cf:view:cancelRead") {
      this.pending.get(id)?.abort();
      this.pending.delete(id);
      return;
    }
    const watch = type === "cf:view:watchResource";
    if (!watch && type !== "cf:view:read") return;
    if (this.watches.has(id) || this.pending.has(id)) return;
    if (msg.version !== 1 || typeof command !== "string" || !artifactReads.includes(command) ||
        !args || typeof args !== "object" || Array.isArray(args) ||
        (watch ? this.watches.size >= 16 : this.pending.size >= 8)) {
      this.respond(id, watch, { ok: false, error: "Invalid or unavailable artifact resource" });
      return;
    }
    const query = { ...this.identity, resource: command, argsJson: JSON.stringify(args) };
    if (watch) {
      const sub = { query };
      this.watches.set(id, sub);
      this.start(id, sub);
    } else {
      // Even a previously denied caller may have been granted access from
      // another window. The daemon checks again for every one-shot read.
      void this.read(id, query);
    }
  }

  private async read(id: number, query: ArtifactQuery) {
    const controller = new AbortController();
    this.pending.set(id, controller);
    try {
      const result = await readArtifactResource(query, controller.signal);
      if (!controller.signal.aborted) this.respond(id, false, result);
    } catch (err) {
      if (!controller.signal.aborted) this.respond(id, false, artifactAccessLost(err) ? revoked : { ok: false, error: errorMessage(err) });
    } finally {
      if (this.pending.get(id) === controller) this.pending.delete(id);
    }
  }

  private start(id: number, sub: Subscription) {
    sub.stop = runStream<ArtifactResult>({
      open: signal => watchArtifactResource(sub.query, signal),
      onEvent: result => { this.respond(id, true, result); },
      onError: err => {
        if (artifactAccessLost(err)) {
          this.setAccess(false);
          // Deny and regrant may have both landed before the old stream
          // reported its cancellation. Reconcile with the current edition.
          this.recheck();
          return;
        }
        if (artifactWatchUnavailable(err)) {
          sub.stop?.();
          this.watches.delete(id);
        }
        this.respond(id, true, { ok: false, error: errorMessage(err) });
      },
    });
  }

  setAccess(allowed: boolean) {
    if (allowed) {
      for (const [id, sub] of this.watches) if (!sub.stop) this.start(id, sub);
      return;
    }
    for (const [id, controller] of this.pending) {
      controller.abort();
      this.respond(id, false, revoked);
    }
    this.pending.clear();
    for (const [id, sub] of this.watches) {
      if (!sub.stop) continue;
      sub.stop();
      delete sub.stop;
      this.respond(id, true, revoked);
    }
  }

  close() {
    for (const call of this.pending.values()) call.abort();
    this.pending.clear();
    for (const sub of this.watches.values()) sub.stop?.();
    this.watches.clear();
  }
}

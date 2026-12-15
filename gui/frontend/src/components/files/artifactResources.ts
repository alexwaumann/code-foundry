import { artifactActionGroup, runArtifactAction } from "@/api/artifactActions";
import type { ArtifactDocument } from "@/api/artifactPermissions";
import { credentialArgs } from "@/components/plugin/credentialArgs";
import { artifactCredential, credentialFetch } from "@/api/pageCredential";
import { artifactReadGroup } from "@/api/artifactReads";
import {
  artifactAccessLost, artifactWatchUnavailable, readArtifactResource, watchArtifactEvents, watchArtifactResource,
  type ArtifactEvent, type ArtifactResult,
} from "@/api/artifactResources";
import { errorMessage, runStream, type StreamHandlers } from "@/api/stream";
import type { ArtifactCapability, Source } from "@/pagelib/view";
import { confirmAction } from "@/components/plugin/confirmAction";
import { PageFetches } from "@/components/plugin/pageFetch";
import { PageStreams } from "@/components/plugin/pageStreams";
import { pageCachePolicy } from "@/shell/pageCache";
import { runPRWindowAction, type ThreadPrompt } from "@/components/plugin/prWindowAction";
import type { PageHandle } from "./NativePage";

const revoked = { ok: false, error: "Access is unavailable. Check Permissions.", revoked: true };
const sourceGroups = {
  threads: "threads.read", thread: "threads.read", gh: "pr.read",
  project: "projects.read", workspace: "projects.read", action: "projects.read", gitops: "projects.read",
  settings: "app.read", plugin: "app.read", update: "app.read",
} satisfies Record<Source, ArtifactCapability>;
export const artifactSources = Object.keys(sourceGroups);

type Failure = { error: string; revoked?: boolean };
type Subscription = { group: string; start: () => () => void; fail: (reason: Failure) => void; stop?: () => void };

/** Owned by one mounted native document. Keep subscription intent when
 * access is revoked so a regrant starts a fresh watch with no old data. */
export class ArtifactResources {
  private readonly pending = new Map<number, { group: string | null; controller: AbortController; invoke: boolean; service: boolean }>();
  private readonly feeds = new PageStreams();
  private readonly fetches = new PageFetches();
  private active = false;
  private readonly watches = new Map<number | string, Subscription>();
  private resourceCount = 0;

  constructor(private readonly identity: ArtifactDocument, private readonly port: PageHandle, private readonly recheck: () => void, private readonly askThread?: ThreadPrompt) {}

  // A hidden document can never act on input. During grace only existing
  // feeds continue. Admission to the shared budget also allows new reads.
  setHidden(hidden: boolean, active?: boolean) {
    this.active = hidden && active === true;
    this.feeds.setHidden(hidden, pageCachePolicy.subscribeMs, active);
    if (!hidden) return;
    if (active === false) this.fetches.stop(this.port);
    for (const [id, call] of this.pending) {
      if ((call.group && !call.invoke && active !== false) || (call.service && this.active)) continue;
      call.controller.abort();
      this.pending.delete(id);
      this.respond(id, false, { ok: false, reason: "cancelled", error: call.invoke ? "Action cancelled" : "Read cancelled" });
    }
  }

  get activeGroups(): Set<string> {
    const groups = new Set<string>();
    for (const sub of this.watches.values()) groups.add(sub.group);
    for (const call of this.pending.values()) if (call.group) groups.add(call.group);
    return groups;
  }

  private respond(id: number, watch: boolean, result: object) {
    this.port.post({ type: watch ? "cf:view:resource" : "cf:view:response", id, result }, "*");
  }

  receive(msg: Record<string, unknown>) {
    if (this.fetches.receive(msg, this.port, this.identity, this.feeds.hidden && !this.active && "Requests are paused while this tab is hidden")) return;
    const { id, command, args, type, source } = msg;
    if (type === "cf:view:watch" || type === "cf:view:unwatch") {
      if (typeof source !== "string" || !Object.hasOwn(sourceGroups, source)) return;
      if (type === "cf:view:unwatch") {
        this.remove(source);
      } else if (!this.watches.has(source)) {
        this.listen<ArtifactEvent>(source, sourceGroups[source as Source],
          signal => watchArtifactEvents(this.identity, source, signal),
          value => { this.port.post({ type: "cf:view:event", source, ...value }, "*"); },
          failure => { this.port.post({ type: "cf:view:eventError", source, failure }, "*"); });
      }
      return;
    }
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return;
    if (type === "cf:view:unwatchResource") {
      this.remove(id);
      return;
    }
    if (type === "cf:view:cancelRead" || type === "cf:view:cancelInvoke") {
      this.pending.get(id)?.controller.abort();
      this.pending.delete(id);
      return;
    }
    if (type === "cf:view:credential" || type === "cf:view:credentialStatus" || type === "cf:view:credentialFetch") {
      if (this.watches.has(id) || this.pending.has(id)) return;
      const edit = type === "cf:view:credential";
      const input = credentialArgs(type, args);
      if (msg.version !== 1 || (this.feeds.hidden && !(input?.url && this.active)) || this.pending.size >= 8 || (edit && !this.port.present()) ||
          typeof command !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(command) ||
          !input) {
        this.respond(id, false, { ok: false, reason: "failed", error: "Credential unavailable for this page or gesture" });
        return;
      }
      const { url, origin } = input;
      void this.call(id, null, edit, signal => url
        ? credentialFetch(this.identity, command, url, signal)
        : artifactCredential(this.port.id, this.identity, command, edit, signal, origin), !!url);
      return;
    }
    const watch = type === "cf:view:watchResource";
    const invoke = type === "cf:view:invoke";
    if (!watch && !invoke && type !== "cf:view:read") return;
    if (this.watches.has(id) || this.pending.has(id)) return;
    const group = typeof command === "string" && (invoke ? artifactActionGroup(command) : artifactReadGroup(command, watch));
    if (this.feeds.hidden && !watch && !invoke && !this.active) {
      this.respond(id, false, { ok: false, error: "Reads are paused while this tab is hidden." });
      return;
    }
    if (msg.version !== 1 || !group || (invoke && (this.feeds.hidden || !this.port.present())) ||
        !args || typeof args !== "object" || Array.isArray(args) ||
        (watch ? this.resourceCount >= 16 : this.pending.size >= 8)) {
      this.respond(id, watch, { ok: false, error: invoke ? "Action unavailable for this page or gesture" : "Invalid or unavailable artifact resource" });
      return;
    }
    const query = { ...this.identity, resource: command, argsJson: JSON.stringify(args) };
    if (watch) {
      this.listen<ArtifactResult>(id, group,
        signal => watchArtifactResource(query, signal),
        result => { this.respond(id, true, result); },
        failure => { this.respond(id, true, { ok: false, ...failure }); });
    } else {
      void this.call(id, group, invoke, signal => invoke
        ? runArtifactAction(this.identity, command, query.argsJson, signal, confirmAction,
          (data, active, check) => runPRWindowAction(command, data, active, check, this.askThread))
        : readArtifactResource(query, signal));
    }
  }

  private async call(id: number, group: string | null, invoke: boolean, run: (signal: AbortSignal) => Promise<object>, service = false) {
    const controller = new AbortController();
    this.pending.set(id, { controller, group, invoke, service });
    try {
      const result = await run(controller.signal);
      if (!controller.signal.aborted) this.respond(id, false, result);
    } catch (err) {
      if (!controller.signal.aborted) this.respond(id, false, artifactAccessLost(err) ? revoked : { ok: false, error: errorMessage(err) });
    } finally {
      if (this.pending.get(id)?.controller === controller) this.pending.delete(id);
    }
  }

  private remove(key: number | string) {
    this.watches.get(key)?.stop?.();
    if (this.watches.delete(key) && typeof key === "number") this.resourceCount--;
  }

  // One event stream per source, separate from the 16 query subscriptions.
  private listen<T>(key: number | string, group: string, open: StreamHandlers<T>["open"],
    onEvent: StreamHandlers<T>["onEvent"], fail: Subscription["fail"]) {
    const start = () => this.feeds.subscribe(() => runStream<T>({
      open, onEvent,
      onError: err => {
        if (artifactAccessLost(err)) {
          this.setAccess(group, false);
          // A regrant may have arrived before the old stream ended.
          this.recheck();
          return;
        }
        if (artifactWatchUnavailable(err)) this.remove(key);
        fail({ error: errorMessage(err) });
      },
    }));
    if (typeof key === "number") this.resourceCount++;
    this.watches.set(key, { group, start, fail, stop: start() });
  }

  setAccess(group: string, allowed: boolean) {
    if (allowed) {
      for (const sub of this.watches.values()) if (sub.group === group && !sub.stop) sub.stop = sub.start();
      return;
    }
    for (const [id, call] of this.pending) {
      if (call.group !== group) continue;
      call.controller.abort();
      this.pending.delete(id);
      this.respond(id, false, revoked);
    }
    for (const sub of this.watches.values()) {
      if (sub.group !== group || !sub.stop) continue;
      sub.stop();
      delete sub.stop;
      sub.fail(revoked);
    }
  }

  close() {
    for (const call of this.pending.values()) call.controller.abort();
    this.pending.clear();
    this.fetches.stop();
    for (const sub of this.watches.values()) sub.stop?.();
    this.watches.clear();
    this.feeds.dispose();
    this.resourceCount = 0;
  }
}

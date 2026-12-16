import { artifactActions, runArtifactAction } from "@/api/artifactActions";
import type { ArtifactDocument } from "@/api/page";
import { credentialArgs } from "@/components/plugin/credentialArgs";
import { notSelected, selectedFields } from "@/components/plugin/selectedFields";
import { artifactCredential, credentialFetch } from "@/api/pageCredential";
import { isArtifactRead, needsOpenPage } from "@/api/artifactReads";
import {
  artifactAccessLost, artifactWatchUnavailable, holdArtifact, prefetchArtifactResource, readArtifactResource, watchArtifactEvents, watchArtifactResource,
  type ArtifactEvent, type ArtifactResult,
} from "@/api/artifactResources";
import { pageFailure, type PageFailure } from "@/api/pageFailure";
import { errorMessage, runStream, type StreamHandlers } from "@/api/stream";
import type { Source } from "@/pagelib/view";
import { PageFetches } from "@/components/plugin/pageFetch";
import { PagePrefetches } from "@/components/plugin/pagePrefetches";
import { PageStreams } from "@/components/plugin/pageStreams";
import { pageCachePolicy } from "@/shell/pageCache";
import { endAction, navigationAsks, type ThreadPrompt } from "@/components/plugin/pageAction";
import type { PageHandle } from "./NativePage";

/** What the page's own window is to its calls. */
export type PagePort = Pick<PageHandle, "id" | "post" | "present">;

const revoked = { ok: false, error: "This page is no longer trusted to use Code Foundry.", revoked: true };
export const artifactSources: readonly string[] = [
  "threads", "thread", "gh", "project", "workspace", "action", "gitops", "settings", "plugin", "update",
] satisfies readonly Source[];

// A read, also one of a connected service, may go on while the tab works in the background.
type Call = "read" | "invoke" | "credential" | "service";
type Failure = PageFailure & { revoked?: boolean };

/** Owned by one mounted document: a native one, or one in a frame for its reads and watches
 * (framedResources.ts). `lost` hears the daemon end a stream because the page, or this version
 * of it, is no longer trusted. */
export class ArtifactResources {
  private readonly pending = new Map<number, { controller: AbortController; kind: Call; asks?: AbortController | undefined }>();
  private readonly feeds = new PageStreams();
  private readonly fetches = new PageFetches();
  private readonly prefetches = new PagePrefetches();
  private active = false;
  /** The page was given a read back that met it hidden, and asks nothing until it hears that it is in view. */
  private parked = false;
  private readonly watches = new Map<number | string, () => void>();
  private resourceCount = 0;
  private held?: { ready: Promise<void>; stop: () => void } | undefined;

  constructor(private readonly identity: ArtifactDocument, private readonly port: PagePort, private readonly lost: () => void, private readonly askThread?: ThreadPrompt) {}

  // A hidden document can never act on input. During grace only existing
  // feeds continue. Admission to the shared budget also allows new reads.
  setHidden(hidden: boolean, active?: boolean) {
    this.active = hidden && active === true;
    this.feeds.setHidden(hidden, pageCachePolicy.subscribeMs, active);
    if (this.parked && (!hidden || active)) {
      this.parked = false;
      this.port.post({ type: "cf:view:resume" }, "*");
    }
    if (!hidden) return;
    this.prefetches.stop();
    if (active === false) this.fetches.stop(this.port);
    for (const [id, call] of this.pending) {
      if ((call.kind === "read" && active !== false) || (call.kind === "service" && this.active)) continue;
      if (call.asks) {
        call.asks.abort();
        continue;
      }
      call.controller.abort();
      this.pending.delete(id);
      if (call.kind === "invoke" || call.kind === "credential") this.respond(id, false, { ok: false, reason: "cancelled", error: "Action cancelled" });
      else this.park(id);
    }
  }

  /** Gives a read back to a page behind another tab, which asks again once it is in view. */
  private park(id: number) {
    this.parked = true;
    this.port.post({ type: "cf:view:held", id }, "*");
  }

  private respond(id: number, watch: boolean, result: object) {
    this.port.post({ type: watch ? "cf:view:resource" : "cf:view:response", id, result }, "*");
  }

  receive(msg: Record<string, unknown>) {
    if (this.fetches.receive(msg, this.port, this.identity, this.feeds.hidden && !this.active && "Requests are paused while this tab is hidden")) return;
    if (this.prefetches.receive(msg, this.port, this.feeds.hidden || msg.version !== 1 ? null
      : (resource, argsJson) => prefetchArtifactResource({ ...this.identity, resource, argsJson }, AbortSignal.timeout(15000)))) return;
    const { id, command, args, type, source } = msg;
    if (type === "cf:view:watch" || type === "cf:view:unwatch") {
      if (typeof source !== "string" || !artifactSources.includes(source)) return;
      if (type === "cf:view:unwatch") {
        this.remove(source);
      } else if (!this.watches.has(source)) {
        this.listen<ArtifactEvent>(source,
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
      if (this.feeds.hidden && !this.active && !edit) {
        this.park(id);
        return;
      }
      if (msg.version !== 1 || (this.feeds.hidden && edit) || this.pending.size >= 8 || (edit && !this.port.present()) ||
          typeof command !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(command) ||
          !input) {
        this.respond(id, false, { ok: false, reason: "failed", error: "Credential unavailable for this page or gesture" });
        return;
      }
      const { url, origin } = input;
      void this.call(id, edit ? "credential" : "service", signal => url
        ? credentialFetch(this.identity, command, url, signal)
        : artifactCredential(this.port.id, this.identity, command, edit, signal, origin));
      return;
    }
    const watch = type === "cf:view:watchResource";
    const invoke = type === "cf:view:invoke";
    if (!watch && !invoke && type !== "cf:view:read") return;
    if (this.watches.has(id) || this.pending.has(id)) return;
    if (this.feeds.hidden && !watch && !invoke && !this.active) {
      this.park(id);
      return;
    }
    if (msg.version !== 1 || typeof command !== "string" || !(invoke ? artifactActions.includes(command) : isArtifactRead(command, watch)) || (invoke && (this.feeds.hidden || !this.port.present())) ||
        !args || typeof args !== "object" || Array.isArray(args) ||
        (watch ? this.resourceCount >= 16 : this.pending.size >= 8)) {
      this.respond(id, watch, invoke
        ? { ok: false, error: "Action unavailable for this page or gesture" }
        : { ok: false, code: "failed", error: "Invalid or unavailable artifact resource" });
      return;
    }
    const fields = invoke ? {} : selectedFields(msg.select);
    if (!fields) {
      this.respond(id, watch, notSelected);
      return;
    }
    const query = { ...this.identity, resource: command, argsJson: JSON.stringify(args), ...fields };
    if (watch) {
      this.listen<ArtifactResult>(id,
        signal => watchArtifactResource({ ...query, viewId: this.port.id }, signal),
        result => { this.respond(id, true, result); },
        failure => { this.respond(id, true, { ok: false, ...failure }); });
    } else {
      const asks = invoke ? navigationAsks(command) : undefined;
      void this.call(id, invoke ? "invoke" : "read", signal => invoke
        ? runArtifactAction(this.identity, { command, argsJson: query.argsJson, yes: msg.yes === true }, signal,
          (reply, active, answer) => endAction(command, reply, active, answer, this.askThread, asks?.signal))
        : needsOpenPage(command)
          ? this.hold().then(() => readArtifactResource({ ...query, viewId: this.port.id }, signal))
          : readArtifactResource(query, signal), asks);
    }
  }

  // Not one of the feeds, which pause in a hidden tab: what the page got is for as long as
  // its document lives. The first read that needs it opens it.
  private hold(): Promise<void> {
    if (this.held) return this.held.ready;
    let stop = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      let opened = false;
      stop = runStream<"held">({
        open: signal => holdArtifact(this.identity, this.port.id, signal),
        onEvent: () => { opened = true; resolve(); },
        onError: err => {
          const lost = artifactAccessLost(err);
          // One that was open comes back by itself, and until then the daemon refuses the read.
          if (opened && !lost) return;
          stop();
          this.held = undefined;
          reject(err instanceof Error ? err : new Error(errorMessage(err)));
          if (lost) this.lost();
        },
      });
    });
    this.held = { ready, stop };
    return ready;
  }

  private async call(id: number, kind: Call, run: (signal: AbortSignal) => Promise<object>, asks?: AbortController) {
    const controller = new AbortController();
    this.pending.set(id, { controller, kind, asks });
    try {
      const result = await run(controller.signal);
      if (!controller.signal.aborted) this.respond(id, false, result);
    } catch (err) {
      if (!controller.signal.aborted) this.respond(id, false, artifactAccessLost(err) ? revoked
        : { ok: false, ...(kind === "read" ? pageFailure(err) : { reason: "failed", error: errorMessage(err) }) });
    } finally {
      if (this.pending.get(id)?.controller === controller) this.pending.delete(id);
    }
  }

  private remove(key: number | string) {
    this.watches.get(key)?.();
    if (this.watches.delete(key) && typeof key === "number") this.resourceCount--;
  }

  // One event stream per source, separate from the 16 query subscriptions.
  private listen<T>(key: number | string, open: StreamHandlers<T>["open"],
    onEvent: StreamHandlers<T>["onEvent"], fail: (reason: Failure) => void) {
    if (typeof key === "number") this.resourceCount++;
    this.watches.set(key, this.feeds.subscribe(() => runStream<T>({
      open, onEvent,
      onError: err => {
        if (artifactAccessLost(err)) {
          this.remove(key);
          fail(revoked);
          this.lost();
          return;
        }
        if (artifactWatchUnavailable(err)) this.remove(key);
        fail(typeof key === "number" ? pageFailure(err) : { error: errorMessage(err) });
      },
    })));
  }

  close() {
    for (const call of this.pending.values()) call.controller.abort();
    this.pending.clear();
    this.fetches.stop();
    this.prefetches.stop();
    this.held?.stop();
    this.held = undefined;
    for (const stop of this.watches.values()) stop();
    this.watches.clear();
    this.feeds.dispose();
    this.resourceCount = 0;
  }
}

import { artifactActions, runArtifactAction } from "@/api/artifactActions";
import type { ArtifactDocument } from "@/api/page";
import { credentialArgs } from "@/components/plugin/credentialArgs";
import { notSelected, selectedFields } from "@/components/plugin/selectedFields";
import { artifactCredential, credentialFetch } from "@/api/pageCredential";
import { isArtifactRead, needsOpenPage } from "@/api/artifactReads";
import {
  artifactAccessLost, holdArtifact, prefetchArtifactResource, readArtifactResource,
} from "@/api/artifactResources";
import { watchArtifactResources, type PageWatch } from "@/api/pageWatches";
import type { SettledReply } from "@/api/pageAct";
import { cancelled, failed, noGesture, pageFailure, tooManyCalls } from "@/api/pageFailure";
import { errorMessage, runStream } from "@/api/stream";
import { LISTED } from "@/lib/bridge";
import type { PageResult } from "@/pagelib/result";
import { PageFetches } from "@/components/plugin/pageFetch";
import { PagePrefetches } from "@/components/plugin/pagePrefetches";
import { PageStreams } from "@/components/plugin/pageStreams";
import { maxWatches, PageWatches } from "@/components/plugin/pageWatches";
import { fileName } from "@/lib/filePath";
import { pageCachePolicy } from "@/shell/pageCache";
import { tellEnd } from "@/stores/leftAction";
import { pageActFirst } from "@/stores/unheldGuards";
import { endAction, opensTab, type QuestionGate, type ThreadPrompt } from "@/components/plugin/pageAction";
import { PageGesture } from "@/components/plugin/pageGesture";
import { keyboardToOpened } from "@/shell/keyboardFollowsOpen";
import type { PageHandle } from "./NativePage";

/** What the page's own window is to its calls. */
export type PagePort = Pick<PageHandle, "id" | "post" | "press">;

const revoked = failed("untrusted", "this page is no longer trusted to use Code Foundry");
const hiddenTab = failed("unavailable", "this runs only while the page's tab is on screen");

// A read, also one of a connected service, may go on while the tab works in the background.
type Call = "read" | "invoke" | "credential" | "service";
interface Pending {
  controller: AbortController;
  kind: Call;
  /** Of an action: ends what it needs its page on screen for, a question and what this window does. */
  asks?: AbortController | undefined;
  /** It goes on when it has covered its page, which hears how it went. */
  navigates?: boolean;
  /** An action that has succeeded. The page hears of it once its watches show what it did. */
  done?: true;
  /** The page was hidden meanwhile and was told "cancelled", or it has gone. */
  left?: true;
}

/** The page hears no more of a call. A question and a read end with that. An action goes on, as
 * the daemon may be well into it, and the user hears how it ends. */
function leave(call: Pending) {
  call.asks?.abort();
  if (call.kind === "invoke") call.left = true;
  else call.controller.abort();
}

/** Why a page's read, watch or action is refused by what it names and passes, or null. */
function askRefused(command: unknown, args: unknown, version: unknown, kind: "read" | "watch" | "action"): PageResult<never> | null {
  const what = kind === "action" ? "action" : "read";
  if (typeof command !== "string" || !(kind === "action" ? artifactActions.includes(command) : isArtifactRead(command, kind === "watch"))) {
    return failed("invalid", `there is no ${what} ${JSON.stringify(command)} for a page that is not a plugin's: ${LISTED[what]}`);
  }
  return version !== 1 || !args || typeof args !== "object" || Array.isArray(args) ? failed("invalid", `the arguments of ${command} are an object`) : null;
}

/** Owned by one mounted document: a native one, or one in a frame for its reads and watches
 * (framedResources.ts). `lost` hears the daemon end a stream because the page, or this version
 * of it, is no longer trusted. */
export class ArtifactResources {
  private readonly pending = new Map<number, Pending>();
  private readonly feeds = new PageStreams();
  private readonly fetches = new PageFetches();
  private readonly prefetches = new PagePrefetches();
  private readonly gesture = new PageGesture();
  private active = false;
  /** The page was given a read back that met it hidden, and asks nothing until it hears that it is in view. */
  private parked = false;
  private readonly watches: PageWatches;
  private held?: { ready: Promise<void>; stop: () => void } | undefined;

  constructor(private readonly identity: ArtifactDocument, private readonly port: PagePort, private readonly lost: () => void, private readonly asks: { prompt?: ThreadPrompt; gate?: QuestionGate; thread?: string } = {}) {
    this.watches = new PageWatches(this.feeds, {
      open: (session, start, signal) => watchArtifactResources(identity, session, start, signal),
      tell: values => { port.post({ type: "cf:view:resource", values }, "*"); },
      lost: err => {
        if (!artifactAccessLost(err)) return null;
        lost();
        return revoked;
      },
    });
  }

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
    this.gesture.reset();
    this.prefetches.stop();
    if (active === false) this.fetches.stop(this.port);
    for (const [id, call] of this.pending) {
      if ((call.kind === "read" && active !== false) || (call.kind === "service" && this.active) || call.done) continue;
      if (call.navigates) {
        call.asks?.abort();
        continue;
      }
      leave(call);
      this.pending.delete(id);
      if (call.kind === "invoke" || call.kind === "credential") this.respond(id, false, cancelled);
      else this.park(id);
    }
  }

  /** Gives a read back to a page behind another tab, which asks again once it is in view. */
  private park(id: number) {
    this.parked = true;
    this.port.post({ type: "cf:view:held", id }, "*");
  }

  private respond(id: number, watch: boolean, result: PageResult<unknown>) {
    this.port.post({ type: watch ? "cf:view:resource" : "cf:view:response", id, result }, "*");
  }

  receive(msg: Record<string, unknown>) {
    if (this.fetches.receive(msg, this.port, this.identity, this.feeds.hidden && !this.active && failed("unavailable", "requests are paused while this tab is hidden"), () => this.gesture.hold(this.port.press()))) return;
    if (this.prefetches.receive(msg, this.port, this.feeds.hidden || msg.version !== 1 ? null
      : (resource, argsJson) => prefetchArtifactResource({ ...this.identity, resource, argsJson }, AbortSignal.timeout(15000)))) return;
    if (msg.type === "cf:view:watchResources") {
      // Each takes the checks of a read, and one that fails is refused alone.
      const list = Array.isArray(msg.watches) && msg.watches.length <= maxWatches ? msg.watches as unknown[] : [];
      const ids = new Set<number>();
      const watches = list.flatMap(entry => entry && typeof entry === "object" && !Array.isArray(entry) ? this.watchOf(entry as Record<string, unknown>, ids) ?? [] : []);
      if (watches.length) this.watches.add(watches);
      return;
    }
    const { id, command, args, type } = msg;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return;
    if (type === "cf:view:unwatchResource") {
      this.watches.remove(id);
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
      const refused = msg.version !== 1 || typeof command !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(command) || !input
        ? failed("invalid", "a key is named with up to 128 letters, digits, dots, hyphens and underscores, and its request takes one URL")
        : edit && this.feeds.hidden ? hiddenTab : edit && !this.gesture.allows(this.port.press()) ? noGesture : this.pending.size >= 8 ? tooManyCalls : null;
      if (refused || !input || typeof command !== "string") {
        this.respond(id, false, refused ?? cancelled);
        return;
      }
      const { url, origin } = input;
      void this.call(id, edit ? "credential" : "service", signal => url
        ? credentialFetch(this.identity, command, url, signal)
        : artifactCredential(this.port.id, this.identity, command, edit, signal, origin));
      return;
    }
    const invoke = type === "cf:view:invoke";
    if (!invoke && type !== "cf:view:read") return;
    if (this.watches.has(id) || this.pending.has(id)) return;
    if (this.feeds.hidden && !invoke && !this.active) {
      this.park(id);
      return;
    }
    const refused = askRefused(command, args, msg.version, invoke ? "action" : "read")
      ?? (invoke && this.feeds.hidden ? hiddenTab : invoke && !this.gesture.allows(this.port.press()) ? noGesture
        : this.pending.size >= 8 ? tooManyCalls : null);
    if (refused || typeof command !== "string") {
      this.respond(id, false, refused ?? cancelled);
      return;
    }
    const fields = invoke ? {} : selectedFields(msg.select);
    if (!fields) {
      this.respond(id, false, notSelected);
      return;
    }
    const query = { ...this.identity, resource: command, argsJson: JSON.stringify(args), ...fields };
    const shown = invoke ? new AbortController() : undefined;
    // The number that the act's reply brought for the page's watches, which they wait for in place of asking Settle.
    let replied: SettledReply | undefined;
    const session = invoke ? this.settleSession() : undefined;
    const settle = session && { settle: { session, got: (reply: SettledReply | undefined) => { replied = reply; } } };
    // An invoke runs only after the user's press: the tab it opens with the focus takes the keyboard.
    const opened = invoke && opensTab(command) ? { opened: keyboardToOpened } : {};
    void this.call(id, invoke ? "invoke" : "read", (signal, agreed) => invoke
      ? runArtifactAction(this.identity, { command, argsJson: query.argsJson, yes: msg.yes === true, threadId: this.asks.thread ?? "", before: () => pageActFirst(command, query.argsJson, this.asks.thread ?? ""), ...settle, ...opened }, signal,
        (reply, active, answer) => endAction(command, reply, active, answer, { ...this.asks, shown: shown?.signal, agreed }))
      : needsOpenPage(command)
        ? this.hold().then(() => readArtifactResource({ ...query, viewId: this.port.id }, signal))
        : readArtifactResource(query, signal), shown, invoke ? command : undefined, () => replied);
  }

  /** One watch of a page's list once it has passed the checks of a read, else null: a refused one hears why. `ids` are the list's so far. */
  private watchOf(entry: Record<string, unknown>, ids: Set<number>): PageWatch | null {
    const { id, command, args } = entry;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || ids.has(id) || this.watches.has(id) || this.pending.has(id)) return null;
    ids.add(id);
    const refused = askRefused(command, args, entry.version, "watch");
    if (refused || typeof command !== "string") {
      this.respond(id, true, refused ?? cancelled);
      return null;
    }
    const fields = selectedFields(entry.select);
    if (!fields) {
      this.respond(id, true, notSelected);
      return null;
    }
    return { id, resource: command, argsJson: JSON.stringify(args), ...fields };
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

  /** PageWatches.settled, for an action of the page that another than this one runs. */
  settled(began?: number, action?: string, reply?: SettledReply) { return this.watches.settled(began, action, reply); }

  /** PageWatches.settleSession, for the act of such an action. */
  settleSession() { return this.watches.settleSession(); }

  private async call(id: number, kind: Call, run: (signal: AbortSignal, agreed: () => void) => Promise<PageResult<unknown>>, asks?: AbortController, action?: string, replied?: () => SettledReply | undefined) {
    const controller = new AbortController();
    const call: Pending = { controller, kind, asks, navigates: !!action && opensTab(action) };
    // An invoke runs only after the user's press: the tab it opens with the focus takes the keyboard.
    const respond = (result: PageResult<unknown>) => {
      if (call.left) tellEnd(action ?? "", fileName(this.identity.path), result);
      else if (!controller.signal.aborted) this.respond(id, false, result);
    };
    this.pending.set(id, call);
    const acts = kind === "invoke" || kind === "credential" ? this.gesture.start() : undefined;
    // While the message's press is still known: this runs as the message arrives.
    const held = kind === "read" || kind === "service" ? this.gesture.hold(this.port.press()) : undefined;
    let declined = false;
    try {
      const began = Date.now();
      const result = await run(controller.signal, () => { acts?.agreed(); });
      declined = !result.ok && result.code === "declined";
      if (kind === "credential" && result.ok) acts?.agreed();
      if (kind === "invoke" && result.ok && !call.left) {
        call.done = true;
        await this.settled(began, action, replied?.());
      }
      respond(result);
    } catch (err) {
      respond(artifactAccessLost(err) ? revoked : pageFailure(err));
    } finally {
      acts?.end(declined);
      held?.end();
      if (this.pending.get(id)?.controller === controller) this.pending.delete(id);
    }
  }

  close() {
    for (const call of this.pending.values()) leave(call);
    this.pending.clear();
    this.fetches.stop();
    this.prefetches.stop();
    this.held?.stop();
    this.held = undefined;
    this.watches.clear();
    this.feeds.dispose();
  }
}

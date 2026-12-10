/**
 * The shot broker (internal/shot/broker.go) as UiService serves it (internal/api/ui.go): one
 * capturer at a time holds WatchShots and answers each request with PublishShot. A plugin
 * surface shot (PluginService.ShotSurface) and a page check (PageService.CheckPage) ask it,
 * and wait for the capturer's answer as the daemon does: the PNG (and a page check's
 * report), the app's reason it has none, or the broker's own failure (no capturer, a full
 * queue, the capturer gone, no answer in time).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { PageCheckReport } from "../src/gen/codefoundry/v1/page_pb";
import type { PublishShotRequest, ShotRequestSchema } from "../src/gen/codefoundry/v1/ui_pb";

type ShotRequestInit = MessageInitShape<typeof ShotRequestSchema>;

/** shot's errors, by name, with their words. */
export const SHOT_ERRORS = {
  noCapturer: "the app is not open (code-foundry gui)",
  timeout: "the app did not answer in time",
  gone: "the app closed before it answered",
  busy: "the app has too many screenshots to take; try again",
  unknownId: "no screenshot is waiting on this id (it timed out or was never asked)",
  tooLarge: "the PNG is over 32 MiB",
  notPng: "the bytes are not a PNG",
  empty: "an answer needs a PNG or an error (a page check's, its report)",
} as const;

export type ShotErrorKind = keyof typeof SHOT_ERRORS | "capture" | "canceled";

/** A failed shot: one of shot's errors, or the app's own reason (CaptureError). */
export class ShotError extends Error {
  constructor(
    readonly kind: ShotErrorKind,
    message?: string,
  ) {
    super(message ?? (kind === "capture" || kind === "canceled" ? kind : SHOT_ERRORS[kind]));
  }
}

/** shot.Result. */
export interface ShotResult {
  png: Uint8Array;
  contentHeight: number;
  pageReport?: PageCheckReport;
}

/** shot.DefaultTimeout, MaxPNG and the capturer's backlog. */
const TIMEOUT_MS = 15_000;
const MAX_PNG = 32 << 20;
const QUEUE_LEN = 8;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface Capturer {
  queue: ShotRequestInit[];
  wake: () => void;
  /** Ends its stream (replaced) and fails what it owes. */
  gone: boolean;
  onGone: Set<() => void>;
}

interface Waiter {
  by: Capturer;
  page: boolean;
  settle: (r: { res?: ShotResult; err?: ShotError }) => void;
}

/** newID: "shot-" and 16 hex digits. */
function newId(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return `shot-${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

export class MockShots {
  private capturer: Capturer | null = null;
  private readonly waiting = new Map<string, Waiter>();

  /** Connected: a capturer holds WatchShots. */
  connected(): boolean {
    return this.capturer !== null;
  }

  /** WatchShots: the caller is the capturer until it leaves or another replaces it. */
  async *watch(signal: AbortSignal): AsyncGenerator<MessageInitShape<typeof ShotRequestSchema>> {
    const me: Capturer = { queue: [], wake: () => undefined, gone: false, onGone: new Set() };
    if (this.capturer) this.leave(this.capturer);
    this.capturer = me;
    const onAbort = () => {
      me.wake();
    };
    signal.addEventListener("abort", onAbort);
    try {
      while (!signal.aborted && !me.gone) {
        const next = me.queue.shift();
        if (next) {
          yield next;
          continue;
        }
        await new Promise<void>((r) => {
          me.wake = r;
        });
      }
      if (me.gone && !signal.aborted) throw new ConnectError("another capturer connected", Code.Aborted);
    } finally {
      signal.removeEventListener("abort", onAbort);
      // disconnect: only the current capturer's leaving clears it.
      if (this.capturer === me) {
        this.capturer = null;
        this.leave(me);
      }
    }
  }

  private leave(c: Capturer): void {
    if (c.gone) return;
    c.gone = true;
    c.wake();
    for (const f of [...c.onGone]) f();
  }

  /**
   * Shoot asks the capturer for req (its id set here) and waits for the answer, failing with
   * a ShotError as broker.Shoot does. A page check waits its settle time longer.
   */
  shoot(req: ShotRequestInit, signal?: AbortSignal): Promise<ShotResult> {
    const id = newId();
    const c = this.capturer;
    if (!c) return Promise.reject(new ShotError("noCapturer"));
    if (c.queue.length >= QUEUE_LEN) return Promise.reject(new ShotError("busy"));
    const wait = TIMEOUT_MS + (req.page?.settleMs ?? 0);
    return new Promise<ShotResult>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        this.waiting.delete(id);
        clearTimeout(timer);
        c.onGone.delete(onGone);
        signal?.removeEventListener("abort", onAbort);
      };
      const onGone = () => {
        done();
        reject(new ShotError("gone"));
      };
      const onAbort = () => {
        done();
        reject(new ShotError("canceled", "context canceled"));
      };
      this.waiting.set(id, {
        by: c,
        page: req.page !== undefined,
        settle: (r) => {
          done();
          if (r.err) reject(r.err);
          else if (r.res) resolve(r.res);
        },
      });
      c.onGone.add(onGone);
      signal?.addEventListener("abort", onAbort);
      timer = setTimeout(() => {
        done();
        reject(new ShotError("timeout"));
      }, wait);
      c.queue.push({ ...req, id });
      c.wake();
    });
  }

  /**
   * PublishShot: answers the request m.id with a PNG or the app's reason it has none; a page
   * check's with its report. Throws the RPC's error (NotFound, ResourceExhausted,
   * InvalidArgument) as UiService.PublishShot answers broker.Publish's.
   */
  publish(m: PublishShotRequest): void {
    const w = this.waiting.get(m.id);
    if (!w) throw new ConnectError(SHOT_ERRORS.unknownId, Code.NotFound);
    this.waiting.delete(m.id);
    if (m.error !== "") {
      w.settle({ err: new ShotError("capture", m.error) });
      return;
    }
    const png = m.png;
    const contentHeight = Math.max(m.contentHeight, 0);
    let err: ShotError | undefined;
    let res: ShotResult | undefined;
    if (w.page && !m.pageReport) err = new ShotError("empty");
    else if (w.page && png.length === 0) res = { png, contentHeight, ...(m.pageReport ? { pageReport: m.pageReport } : {}) };
    else if (png.length === 0) err = new ShotError("empty");
    else if (png.length > MAX_PNG) err = new ShotError("tooLarge");
    else if (!PNG_MAGIC.every((b, i) => png[i] === b)) err = new ShotError("notPng");
    else res = { png, contentHeight, ...(m.pageReport ? { pageReport: m.pageReport } : {}) };
    w.settle(err ? { err } : { res });
    if (err) throw new ConnectError(err.message, err.kind === "tooLarge" ? Code.ResourceExhausted : Code.InvalidArgument);
  }
}

/** api.shotError: a failed surface shot as the CLI prints it, "no screenshot: <why>". */
export function surfaceShotError(err: unknown): ConnectError {
  if (!(err instanceof ShotError)) return ConnectError.from(err);
  const code = { timeout: Code.DeadlineExceeded, gone: Code.Unavailable, busy: Code.Unavailable, tooLarge: Code.ResourceExhausted, canceled: Code.Canceled }[err.kind as string] ?? Code.FailedPrecondition;
  return new ConnectError(`no screenshot: ${err.message}`, code);
}

/** api.checkError: a page check that got no report. `noWindow` is api.ErrNoWindow's words. */
export function pageCheckError(err: unknown, noWindow: string): ConnectError {
  if (!(err instanceof ShotError)) return ConnectError.from(err);
  switch (err.kind) {
    case "noCapturer":
      return new ConnectError(noWindow, Code.FailedPrecondition);
    case "timeout":
      return new ConnectError(`not checked: ${err.message}`, Code.DeadlineExceeded);
    case "gone":
    case "busy":
      return new ConnectError(`not checked: ${err.message}`, Code.Unavailable);
    case "canceled":
      return new ConnectError(err.message, Code.Canceled);
    default:
      return new ConnectError(`not checked: ${err.message}`, Code.FailedPrecondition);
  }
}

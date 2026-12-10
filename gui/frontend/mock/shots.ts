/**
 * The shot broker (internal/shot/broker.go) as UiService serves it (internal/api/ui.go): one
 * capturer at a time holds WatchShots and answers each request with PublishShot. The mock
 * has no window host to draw anything, so nothing here asks for a shot (PageService.CheckPage
 * answers that no window is open, mock/pages.ts); a capturer can still connect, be replaced,
 * and be refused an answer to an id nobody asked about, as on the daemon.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { ShotRequestSchema } from "../src/gen/codefoundry/v1/ui_pb";

/** shot.ErrUnknownID. */
const ERR_UNKNOWN_ID = "no screenshot is waiting on this id (it timed out or was never asked)";

export class MockShots {
  /** The capturer's end: closing it ends its stream with Aborted. */
  private capturer: { replaced: () => void } | null = null;
  /** The requests the capturer has yet to draw (none: nothing here asks). */
  private readonly queue: MessageInitShape<typeof ShotRequestSchema>[] = [];

  /** Connected: a capturer holds WatchShots. */
  connected(): boolean {
    return this.capturer !== null;
  }

  /** WatchShots: the caller is the capturer until it leaves or another replaces it. */
  async *watch(signal: AbortSignal): AsyncGenerator<MessageInitShape<typeof ShotRequestSchema>> {
    const state = { replaced: false };
    let wake: () => void = () => undefined;
    const me = {
      replaced: () => {
        state.replaced = true;
        wake();
      },
    };
    this.capturer?.replaced();
    this.capturer = me;
    const onAbort = () => {
      wake();
    };
    signal.addEventListener("abort", onAbort);
    try {
      while (!signal.aborted && !state.replaced) {
        const next = this.queue.shift();
        if (next) {
          yield next;
          continue;
        }
        await new Promise<void>((r) => {
          wake = r;
        });
      }
      if (state.replaced) throw new ConnectError("another capturer connected", Code.Aborted);
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (this.capturer === me) this.capturer = null;
    }
  }

  /** PublishShot: no request ever waits here, so every id is unknown. */
  publish(): void {
    throw new ConnectError(ERR_UNKNOWN_ID, Code.NotFound);
  }
}

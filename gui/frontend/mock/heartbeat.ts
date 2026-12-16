/**
 * StreamHeartbeat (heartbeat.proto): every long-lived server stream the GUI holds sends one
 * once it has carried nothing else for 5 s (api.HeartbeatInterval). It is the stream's sign
 * of life: the GUI's liveness watchdog (src/api/stream.ts) reconnects a stream that
 * heartbeated and then went silent, and its events store shows "no live updates" after 20 s
 * of nothing at all.
 *
 * withHeartbeats wraps a router so every service registered on it, the areas' methods
 * included (mock/areas), gets the heartbeat on the streams the daemon gives one.
 */
import type { DescService } from "@bufbuild/protobuf";
import type { ConnectRouter, HandlerContext, ServiceImpl } from "@connectrpc/connect";

/** api.HeartbeatInterval. */
export const HEARTBEAT_MS = 5000;

/**
 * A stream's heartbeat message, by "<service type name>/<method local name>". EventService's
 * is stamped with the epoch by `event`.
 */
function beats(event: () => unknown): Record<string, () => unknown> {
  const oneof = (field: string) => () => ({ [field]: { case: "heartbeat", value: {} } });
  const field = () => ({ heartbeat: {} });
  return {
    "codefoundry.v1.EventService/watch": event,
    "codefoundry.v1.PageService/watchArtifactEvents": field,
    "codefoundry.v1.PageService/watchArtifactResource": field,
    "codefoundry.v1.PageService/watchArtifactResources": field,
    "codefoundry.v1.ThreadService/watchThread": oneof("event"),
    "codefoundry.v1.TerminalService/attach": oneof("event"),
    "codefoundry.v1.EmberService/watchBoard": field,
    "codefoundry.v1.PluginService/watchSurface": oneof("update"),
    "codefoundry.v1.PluginService/watchFrontendResource": field,
    "codefoundry.v1.DataService/watch": field,
    "codefoundry.v1.PluginService/watchFrontendResources": field,
    "codefoundry.v1.DictationService/watch": field,
    "codefoundry.v1.DictationService/session": oneof("event"),
    "codefoundry.v1.SearchService/watch": oneof("event"),
    "codefoundry.v1.SearchService/watchRecent": field,
  };
}

/** src's messages, and `beat()` whenever src has sent nothing for `ms`; ends with src or the signal. */
export async function* withHeartbeat<T>(src: AsyncIterable<T>, beat: () => T, signal: AbortSignal, ms = HEARTBEAT_MS): AsyncGenerator<T> {
  const it = src[Symbol.asyncIterator]();
  let pending: Promise<IteratorResult<T>> | null = null;
  const aborted = new Promise<"aborted">((resolve) => {
    if (signal.aborted) resolve("aborted");
    else
      signal.addEventListener(
        "abort",
        () => {
          resolve("aborted");
        },
        { once: true },
      );
  });
  try {
    for (;;) {
      pending ??= it.next();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = new Promise<"beat">((resolve) => {
        timer = setTimeout(() => {
          resolve("beat");
        }, ms);
      });
      const r = await Promise.race([pending, tick, aborted]);
      clearTimeout(timer);
      if (r === "aborted") return;
      if (r === "beat") {
        yield beat();
        continue;
      }
      pending = null;
      if (r.done) return;
      yield r.value;
    }
  } finally {
    // A next still pending ends with the signal (every source here watches it).
    void it.return?.(undefined);
  }
}

/** router, with the heartbeat on every stream the daemon gives one (`event` makes EventService's). */
export function withHeartbeats(router: ConnectRouter, event: () => unknown): ConnectRouter {
  const table = beats(event);
  const wrapped = Object.create(router) as ConnectRouter;
  wrapped.service = <T extends DescService>(service: T, impl: Partial<ServiceImpl<T>>, options?: Parameters<ConnectRouter["service"]>[2]) => {
    const out: Record<string, unknown> = { ...impl };
    for (const [name, fn] of Object.entries(impl)) {
      const beat = table[`${service.typeName}/${name}`];
      if (!beat || typeof fn !== "function") continue;
      const method = fn as (req: unknown, ctx: HandlerContext) => AsyncIterable<unknown>;
      out[name] = (req: unknown, ctx: HandlerContext) => withHeartbeat(method(req, ctx), beat, ctx.signal);
    }
    return router.service(service, out as Partial<ServiceImpl<T>>, options);
  };
  return wrapped;
}

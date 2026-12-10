/**
 * EventService.Watch's loop (internal/api/events.go Watch and stream): the stream joins the
 * hub for its sources (every source when the request names none), then sends their
 * snapshots, or, resuming with since_seq inside the hub's log under the same epoch, the
 * kept events after it instead; then live events until the client goes away or the daemon
 * restarts. A GUI stream is an app window while it is open (mock/clients.ts). The
 * heartbeat is the router's (mock/heartbeat.ts).
 */
import { ClientKind, EventSource, type WatchEventsRequest } from "../src/gen/codefoundry/v1/events_pb";
import type { SourcedEvent } from "./eventHub";
import type { EventInit, World } from "./world";

export async function* watchEvents(world: World, req: WatchEventsRequest, snapshot: () => SourcedEvent[], signal: AbortSignal): AsyncGenerator<EventInit> {
  // selectSources: an empty list keeps all.
  const want = (s: EventSource) => req.sources.length === 0 || req.sources.includes(s);
  const hub = world.events;
  const { replay, live } = hub.join(signal, want, req.sinceSeq, req.sinceEpoch);
  const ui = want(EventSource.UI);
  if (ui) world.uiEventWatchers++;
  // Joined before the first send: a GUI that sees an event knows SetClientState finds it.
  const leave = req.clientKind === ClientKind.GUI ? world.clients.join(req.clientId, { visible: req.visible, focused: req.focused }) : () => undefined;
  try {
    if (replay) {
      for (const e of replay) yield e.event;
      // A GUI resuming with nothing missed is told at once that the resume worked.
      if (replay.length === 0 && req.clientKind === ClientKind.GUI) yield hub.own({ event: { case: "heartbeat", value: {} } });
    } else {
      for (const e of snapshot()) if (want(e.source)) yield hub.own(e.event);
    }
    for await (const e of live) yield e.event;
  } finally {
    if (ui) world.uiEventWatchers--;
    leave();
    void live.return(undefined);
  }
}

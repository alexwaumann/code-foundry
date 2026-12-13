import { create, toJson } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { EventSchema, EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { WatchArtifactEventsRequest } from "../src/gen/codefoundry/v1/page_pb";
import { authorized } from "./artifactResources";
import { sdkSnapshots } from "./eventSnapshots";
import catalog from "./gen/artifact-events.json";
import type { EventInit, World } from "./world";

interface Fields { [name: string]: Fields | null }

function project(value: unknown, fields: Fields | null): unknown {
  if (Array.isArray(value)) return value.map((v: unknown) => project(v, fields));
  if (fields === null) return typeof value === "object" ? undefined : value;
  if (!value || typeof value !== "object") return;
  const result: Record<string, unknown> = {};
  for (const [name, nested] of Object.entries(fields)) {
    if (Object.hasOwn(value, name)) result[name] = project((value as Record<string, unknown>)[name], nested);
  }
  return result;
}

export async function* watchArtifactEvents(world: World, request: WatchArtifactEventsRequest, signal: AbortSignal) {
  if (!Object.hasOwn(catalog, request.source)) throw new ConnectError("unknown artifact event source", Code.InvalidArgument);
  const source = request.source as keyof typeof catalog;
  const { group, field, fields } = catalog[source];
  function check() {
    if (!authorized(world, request, group)) throw new ConnectError("refused", Code.PermissionDenied);
  }
  check();
  const kind = source === "threads" ? EventSource.THREAD_LIST : EventSource[source.toUpperCase() as keyof typeof EventSource];
  const { live, leave } = world.events.join(signal, k => k === kind || k === EventSource.PAGE);
  function encode(event: EventInit, snapshot: boolean) {
    check();
    const data = toJson(EventSchema, create(EventSchema, event)) as Record<string, unknown>;
    const body = project(data[field], fields);
    if (!body || typeof body !== "object" || !Object.keys(body).length) return;
    const eventJson = JSON.stringify({ [field]: body });
    if (Buffer.byteLength(eventJson) > 2 << 20) throw new ConnectError("artifact event exceeds 2 MiB", Code.ResourceExhausted);
    return { snapshot, eventJson };
  }
  try {
    for (const e of sdkSnapshots[source](world)) {
      const out = encode(e.event, true);
      if (out) yield out;
    }
    for await (const e of live) {
      const out = encode(e.event, false);
      if (out) yield out;
    }
  } finally {
    leave();
  }
}

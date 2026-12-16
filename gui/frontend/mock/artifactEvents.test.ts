// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { WatchArtifactEventsRequestSchema } from "../src/gen/codefoundry/v1/page_pb";
import { watchArtifactEvents } from "./artifactEvents";
import { EventHub } from "./eventHub";
import { HOME } from "./filesystem";
import { MockPages } from "./pages";
import type { World } from "./world";

function fixture() {
  const pages = new MockPages(), events = new EventHub();
  const bytes = new TextEncoder().encode("<!-- cf:artifact -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/dashboard.html", artifactId = "dashboard";
  let { documentId } = pages.script(path, { artifact: artifactId });
  const world = { pages, events, threadListSnapshot: () => ({ event: { case: "snapshot", value: {
    threads: [{ id: "1", name: "Initial", flags: [{ reason: "private" }] }],
  } } }) } as unknown as World;
  function decide(trusted: boolean) {
    // Trusting again is another document: the one refused does not come back.
    ({ documentId } = pages.script(path, { trusted: String(trusted) }));
    events.publish({ source: EventSource.PAGE, event: { event: { case: "page", value: { paths: [path] } } } });
  }
  function watch(source: string) {
    const request = create(WatchArtifactEventsRequestSchema, { source, path, artifactId, documentId });
    return watchArtifactEvents(world, request, new AbortController().signal);
  }
  return { events, decide, watch };
}

it("joins before the first snapshot, filters updates and closes when the trust ends", async () => {
  const { events, decide, watch } = fixture();
  decide(false);
  await expect(watch("threads").next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  decide(true);
  await expect(watch("ui").next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  const stream = watch("threads");
  const first = await stream.next();
  expect(first.value).toMatchObject({ snapshot: true });
  expect(JSON.stringify(first)).toContain("Initial");
  expect(JSON.stringify(first)).not.toContain("private");
  expect(events.size).toBe(1);
  events.publish({ source: EventSource.THREAD_LIST, event: { event: { case: "threadList", value: { event: {
    case: "updated", value: { id: "1", name: "Changed", flags: [{ reason: "private" }] },
  } } } } });
  const next = await stream.next();
  expect(next.value).toMatchObject({ snapshot: false });
  expect(JSON.stringify(next)).toContain("Changed");
  expect(JSON.stringify(next)).not.toContain("private");
  decide(false);
  await expect(stream.next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  expect(events.size).toBe(0);
});

it("releases the hub even when the client closes during its snapshot", async () => {
  const { events, watch } = fixture();
  const stream = watch("threads");
  await stream.next();
  await stream.return(undefined);
  expect(events.size).toBe(0);
});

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
  const { documentId } = pages.script(path, { artifact: artifactId });
  const world = { pages, events, threadListSnapshot: () => ({ event: { case: "snapshot", value: {
    threads: [{ id: "1", name: "Initial", claudeSessionId: "private" }],
  } } }) } as unknown as World;
  function decide(choice: "allow" | "deny") {
    const { revision } = pages.permissions({ path }, false);
    pages.permissions({ path, artifact: artifactId, revision, [choice]: "threads.read" }, true);
    events.publish({ source: EventSource.PAGE, event: { event: { case: "page", value: { paths: [path] } } } });
  }
  function watch(source: string) {
    const request = create(WatchArtifactEventsRequestSchema, { source, path, artifactId, documentId });
    return watchArtifactEvents(world, request, new AbortController().signal);
  }
  return { events, decide, watch };
}

it("joins before the first snapshot, filters updates and closes on denial", async () => {
  const { events, decide, watch } = fixture();
  await expect(watch("threads").next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  await expect(watch("ui").next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  decide("allow");
  const stream = watch("threads");
  const first = await stream.next();
  expect(first.value).toMatchObject({ snapshot: true });
  expect(JSON.stringify(first)).toContain("Initial");
  expect(JSON.stringify(first)).not.toContain("private");
  expect(events.size).toBe(1);
  events.publish({ source: EventSource.THREAD_LIST, event: { event: { case: "threadList", value: { event: {
    case: "updated", value: { id: "1", name: "Changed", claudeSessionId: "private" },
  } } } } });
  const next = await stream.next();
  expect(next.value).toMatchObject({ snapshot: false });
  expect(JSON.stringify(next)).toContain("Changed");
  expect(JSON.stringify(next)).not.toContain("private");
  decide("deny");
  await expect(stream.next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  expect(events.size).toBe(0);
});

it("releases the hub even when the client closes during its snapshot", async () => {
  const { events, decide, watch } = fixture();
  decide("allow");
  const stream = watch("threads");
  await stream.next();
  await stream.return(undefined);
  expect(events.size).toBe(0);
});

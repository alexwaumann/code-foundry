// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EMBER_THREAD } from "./ember";
import { World } from "./world";

// internal/command TestThreadStopWaitingAvailability.
it("offers Stop Waiting in a window for any thread but Ember's, and for that one says why at the CLI", () => {
  const world = new World();
  world.settings.update({ "ember.enabled": "true" });
  const ctx = (activeThreadId: string, activeView: string) => create(UiContextSchema, { origin: CallOrigin.UNSPECIFIED, activeThreadId, activeView });
  const offered = (id: string, view: string) =>
    world.listCommands(ctx(id, view), false).some((c) => c.rows.some((r) => r.call === "thread.unsubscribe --all --shells" && r.available));
  const other = [...world.threads.values()].find((t) => !t.resident)?.id ?? "";
  expect([offered(other, "thread"), offered(EMBER_THREAD, "thread"), offered("s-gone", "thread"), offered("", "projects")]).toEqual([true, false, false, false]);
  expect([offered(other, ""), offered(EMBER_THREAD, "")]).toEqual([true, true]);
  expect(() => world.invoke("thread.unsubscribe", ctx("", ""), { thread: EMBER_THREAD, all: "true", shells: "true" }, false, false)).toThrow("is the resident ember thread");
});

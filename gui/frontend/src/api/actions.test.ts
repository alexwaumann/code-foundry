import { create } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { ActionEventSchema } from "@/gen/codefoundry/v1/action_pb";
import { runFromResult, toActionEventView } from "./actions";

describe("toActionEventView", () => {
  it.each([
    ["removed", { case: "removedId" as const, value: "a-1" }, { kind: "removed", id: "a-1" }],
    ["run removed", { case: "runRemovedId" as const, value: "r-1" }, { kind: "runRemoved", id: "r-1" }],
    ["nothing", { case: undefined }, null],
  ])("%s", (_n, event, want) => {
    expect(toActionEventView(create(ActionEventSchema, { event }))).toEqual(want);
  });
});

describe("runFromResult", () => {
  it.each([
    ["a terminal run", '{"id":"r-1","terminalId":"t-9","mode":"ACTION_RUN_MODE_TERMINAL"}', { id: "r-1", terminalId: "t-9" }],
    ["a background run", '{"id":"r-2"}', { id: "r-2", terminalId: "" }],
    ["no run", "{}", null],
    ["empty", "", null],
    ["not JSON", "started", null],
  ])("%s", (_n, json, want) => {
    expect(runFromResult(json)).toEqual(want);
  });
});

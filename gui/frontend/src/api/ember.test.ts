import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { expect, it } from "vitest";
import { EmberBoardSchema } from "@/gen/codefoundry/v1/ember_pb";
import { toEmberBoardView } from "./ember";

it("keeps request anchors, root task ids and dates from WatchBoard", () => {
  const board = create(EmberBoardSchema, {
    requests: [{ id: "item", title: "Search", itemId: "item", taskIds: ["t-one", "t-two"], followupIds: ["more"], decisionIds: ["decision"], createdAt: timestampFromMs(1234), updatedAt: timestampFromMs(5678) }],
  });
  expect(toEmberBoardView(board).requests).toEqual([
    { id: "item", title: "Search", itemId: "item", taskIds: ["t-one", "t-two"], followupIds: ["more"], decisionIds: ["decision"], createdAtMs: 1234, updatedAtMs: 5678 },
  ]);
  expect(toEmberBoardView(create(EmberBoardSchema)).requests).toEqual([]);
});

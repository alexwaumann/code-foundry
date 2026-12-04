import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { writeFailureNotice } from "./writeFailure";

describe("writeFailureNotice", () => {
  const title = "Terminal input was not delivered";
  it.each([
    ["a closed terminal", new ConnectError("terminal not found", Code.NotFound), null],
    ["an exited terminal", new ConnectError("terminal has exited", Code.FailedPrecondition), null],
    ["an unreachable daemon", new TypeError("Load failed"), null],
    ["a cancelled write", new ConnectError("aborted", Code.Canceled), null],
    [
      "a full backlog",
      new ConnectError("terminal input backlog full", Code.ResourceExhausted),
      {
        id: "terminal-write:t1",
        level: "error",
        title,
        description: "The program in this terminal is not reading its input, so the rest of what you pasted or typed was dropped.",
      },
    ],
    ["a daemon error", new ConnectError("write /dev/ptmx: input/output error", Code.Internal), { id: "terminal-write:t1", level: "error", title, description: "write /dev/ptmx: input/output error" }],
    ["a plain error", new Error("boom"), { id: "terminal-write:t1", level: "error", title, description: "boom" }],
  ])("%s", (_name, err, want) => {
    expect(writeFailureNotice("t1", err)).toEqual(want);
  });
});

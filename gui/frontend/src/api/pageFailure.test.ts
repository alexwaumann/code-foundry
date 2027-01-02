// @vitest-environment node
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import { PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { pageFailure } from "./pageFailure";
import { StreamSilentError } from "./stream";

/** What the daemon attaches to a command's own failure (internal/api/command.go). */
const own = (code: string) => [{ desc: CommandFailedSchema, value: { command: "settings.set", code } }];

describe("pageFailure", () => {
  it.each([
    ["what the daemon says", new ConnectError("edited", Code.Aborted, undefined, [{ desc: PageCallFailureSchema, value: { code: "changed" } }]), "changed"],
    ["something that is not there", new ConnectError("no thread s-1", Code.NotFound), "not-found"],
    ["not in this context", new ConnectError("no thread", Code.FailedPrecondition), "not-applicable"],
    ["a refusal that may pass", new ConnectError("thread s-1 is starting", Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "unavailable" } }]), "unavailable"],
    ["the command's own refusal", new ConnectError("can only be changed by you in Settings", Code.FailedPrecondition, undefined, own("failed")), "failed"],
    ["the command of a plugin that is not running", new ConnectError("notes is disabled", Code.FailedPrecondition, undefined, own("unavailable")), "unavailable"],
    ["a plugin that does not answer", new ConnectError("no answer within 1m", Code.FailedPrecondition, undefined, own("timeout")), "timeout"],
    ["an argument that a plugin refuses", new ConnectError("no such note", Code.InvalidArgument, undefined, own("invalid")), "invalid"],
    ["a wrong argument", new ConnectError("missing arg key", Code.InvalidArgument), "invalid"],
    ["too slow", new ConnectError("deadline", Code.DeadlineExceeded), "timeout"],
    ["a rate limit", new ConnectError("gh: rate limited", Code.ResourceExhausted), "unavailable"],
    ["anything else", new ConnectError("boom", Code.Internal), "failed"],
    ["a daemon that is away", new TypeError("Load failed"), "unavailable"],
    ["a daemon that went silent", new StreamSilentError(45_000), "unavailable"],
    ["no error of a call", new Error("no"), "failed"],
  ])("%s", (_name, err, code) => {
    expect(pageFailure(err)).toMatchObject({ ok: false, code });
  });
});

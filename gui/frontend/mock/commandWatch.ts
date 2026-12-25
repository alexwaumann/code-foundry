/** CommandService.Watch (internal/api command.go Watch): a read's --json, now and after each change of what it reads. */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { WatchCommandRequest, WatchCommandResponseSchema } from "../src/gen/codefoundry/v1/command_pb";
import { daemonCommand } from "./gen";
import { changes } from "./pageResources";
import type { World } from "./world";

type Message = MessageInitShape<typeof WatchCommandResponseSchema>;

/**
 * The watch of the read that req names, as the command reads it once: the first message is a
 * heartbeat (the watch is there), then the value each time it may have changed. It is refused
 * what Invoke refuses, and a command without --watch. A read that fails says why, and leaves the
 * value before standing.
 */
export async function* watchCommand(world: World, req: WatchCommandRequest, signal: AbortSignal, rpcError: (err: unknown, command: string) => ConnectError): AsyncGenerator<Message> {
  const read = async () => {
    const out = await world.invoke(req.name, req.context, req.args, false, true, signal);
    return typeof out === "string" ? "" : out.resultJson;
  };
  // What Invoke refuses: an unknown command, one that may not run, arguments that do not hold.
  let first: string;
  try {
    if (daemonCommand(req.name) && !daemonCommand(req.name)?.watch) throw new ConnectError(`${req.name}: --watch: ${req.name} has no --watch`, Code.InvalidArgument);
    first = await read();
  } catch (err) {
    throw rpcError(err, req.name);
  }
  yield { heartbeat: {} };
  let value: string | undefined = first;
  for await (const reason of changes(world, req.name, signal)) {
    void reason;
    if (value === undefined) {
      try {
        value = await read();
      } catch (err) {
        if (signal.aborted) return;
        yield { error: rpcError(err, req.name).rawMessage, code: "failed" };
        continue;
      }
    }
    yield { dataJson: value };
    value = undefined;
  }
}

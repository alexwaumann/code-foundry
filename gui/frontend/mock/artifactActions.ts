import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError, type ServiceImpl } from "@connectrpc/connect";
import { pageOperations, type PageOperation } from "../src/api/pageOperations";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { ArtifactActionResponseSchema, PageService } from "../src/gen/codefoundry/v1/page_pb";
import { navigateArtifact } from "./artifactNavigation";
import { authorized } from "./artifactResources";
import { daemonCommand } from "./gen";
import { isCommitSha, normalizeSlug } from "./ghRules";
import { declaredArgs, declaredResult } from "./pageResults";
import { ConfirmNeeded, type World } from "./world";

const invalid = () => new ConnectError("invalid artifact action", Code.InvalidArgument);

/** The registry's name of a page's argument (internal/store/plugin CommandArg). */
const commandArg = (name: string) => (name === "repo" ? "repo-slug" : name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()));

const isSha = (value: unknown) => typeof value === "string" && isCommitSha(value);

// What an action checks beyond its declaration (internal/pageop pr_actions.go).
const rules: Record<string, (args: Record<string, unknown>) => boolean> = {
  "pr.merge": (a) => isSha(a.headSha),
  "pr.auto-merge": (a) => (a.off ? !a.method && !a.headSha : !!a.method && isSha(a.headSha)),
};

// The arguments of the command that a page does not choose (thread_actions.go).
const fixed: Record<string, Record<string, string>> = { "thread.archive": { archived: "true" } };

function argumentsFor(name: string, { kind, args: declared }: PageOperation, json: string): Record<string, string> {
  let args: Record<string, unknown>;
  try {
    args = declaredArgs(name, json);
    if ("repo" in declared) args.repo = normalizeSlug(String(args.repo));
  } catch { throw invalid(); }
  const texts = Object.entries(args).map(([key, value]) => [key, String(value)] as const);
  if (kind === "navigation") return Object.fromEntries(texts);
  if (!daemonCommand(name) || rules[name]?.(args) === false) throw invalid();
  if ("id" in declared && !/^s-[^,\s]+$/.test(String(args.id))) throw invalid();
  return { ...Object.fromEntries(texts.map(([key, value]) => [commandArg(key), value])), ...fixed[name] };
}

type Handlers = Pick<ServiceImpl<typeof PageService>, "invokeArtifactAction" | "approveArtifactAction">;
export function artifactActionHandlers(world: World): Handlers {
  const questions = new Map<string, { document: string; approve: () => void }>();
  const active = new Map<string, Set<string>>();
  return {
    approveArtifactAction(req) {
      const pending = questions.get(req.confirmationId);
      if (!pending || pending.document !== req.documentId) throw new ConnectError("confirmation unavailable", Code.FailedPrecondition);
      questions.delete(req.confirmationId);
      pending.approve();
      return {};
    },
    async *invokeArtifactAction(req, { signal }) {
      const { command, documentId } = req;
      const spec = pageOperations.get(command);
      if (!spec || spec.kind === "read" || spec.needs === "plugin") throw invalid();
      const check = () => {
        signal.throwIfAborted();
        if (!authorized(world, req)) throw new ConnectError("refused", Code.PermissionDenied);
      };
      check();
      const args = argumentsFor(command, spec, req.argsJson);
      const key = command + JSON.stringify(args, Object.keys(args).sort());
      const calls = active.get(documentId) ?? new Set<string>();
      if (calls.has(key) || calls.size >= 8) throw new ConnectError("action pending", Code.FailedPrecondition);
      active.set(documentId, calls);
      calls.add(key);
      const run = (yes: boolean) => world.invoke(command, create(UiContextSchema, { origin: CallOrigin.PAGE, pagePath: req.path }), args, yes, true, signal);
      const caller = "HTML artifact " + JSON.stringify(basename(req.path));
      async function* ask(id: string, message: MessageInitShape<typeof ArtifactActionResponseSchema>) {
        const { live, leave } = world.events.join(signal, source => source === EventSource.PAGE);
        const approved = new Promise<void>(approve => { questions.set(id, { document: documentId, approve }); });
        try {
          yield message;
          await Promise.race([approved, (async () => {
            for await (const event of live) if (event.source === EventSource.PAGE) check();
            throw new ConnectError("disconnected", Code.Canceled);
          })()]);
          check();
        } finally {
          questions.delete(id);
          leave();
        }
      }
      try {
        if (spec.kind === "navigation") {
          const dataJson = navigateArtifact(world, caller, command, args);
          check();
          if (command === "pr.show" || command === "pr.diff.show") {
            yield { value: { case: "dataJson", value: dataJson } };
          } else if (command.startsWith("pr.thread.") || command === "pr.link.open") {
            const id = randomUUID();
            yield* ask(id, { value: { case: "navigation", value: { id, dataJson } } });
            if (command === "pr.link.open" && dataJson !== navigateArtifact(world, caller, command, args)) throw invalid();
            yield { value: { case: "dataJson", value: "null" } };
          } else {
            yield { value: { case: "navigation", value: { id: "", dataJson } } };
          }
          return;
        }
        let result;
        try { result = await run(false); }
        catch (error) {
          if (!(error instanceof ConfirmNeeded) || error.command !== command || error.declined || Object.keys(error.args).length) throw error;
          check();
          const id = randomUUID();
          const { title, message, confirmLabel: label, tone } = error;
          yield* ask(id, { value: { case: "question", value: { id, title, message, label, tone, caller } } });
          Object.assign(args, error.bind);
          result = await run(true);
        }
        check();
        yield { value: { case: "dataJson", value: JSON.stringify(declaredResult(command, typeof result === "string" ? undefined : JSON.parse(result.resultJson || "null"))) } };
      } catch (err) {
        check();
        if (err instanceof ConnectError && err.code === Code.PermissionDenied) throw err;
        throw new ConnectError(command + " could not complete", Code.FailedPrecondition);
      } finally {
        calls.delete(key);
        if (!calls.size) active.delete(documentId);
      }
    },
  };
}

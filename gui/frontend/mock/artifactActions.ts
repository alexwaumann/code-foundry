import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError, type ServiceImpl } from "@connectrpc/connect";
import { ArgType, CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { ArtifactActionResponseSchema, PageService } from "../src/gen/codefoundry/v1/page_pb";
import { navigateArtifact } from "./artifactNavigation";
import { authorized } from "./artifactResources";
import { daemonCommand } from "./gen";
import catalog from "./gen/artifact-actions.json";
import { isCommitSha, normalizeSlug } from "./ghRules";
import { ConfirmNeeded, type World } from "./world";

const invalid = () => new ConnectError("invalid artifact action", Code.InvalidArgument);
const aliases = new Map([["repo", "repo-slug"], ["headSha", "head-sha"], ["deleteBranch", "delete-branch"]]);

function argumentsFor(name: string, json: string) {
  const spec = catalog[name as keyof typeof catalog];
  const allowed: string[] = spec.args;
  const navigation = "navigation" in spec;
  const cmd = navigation ? undefined : daemonCommand(name);
  if (!navigation && !cmd) throw invalid();
  let data: unknown;
  try { data = JSON.parse(json); } catch { throw invalid(); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw invalid();
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (!allowed.includes(key)) throw invalid();
    const arg = navigation ? key : aliases.get(key) ?? key;
    const type = navigation ? (key === "number" ? ArgType.INT : ArgType.STRING) : cmd?.args.find(a => a.name === arg)?.type;
    if (type === ArgType.INT ? typeof value !== "number" || !Number.isInteger(value) || value < (arg === "index" ? 0 : 1) || value > 2147483647
      : type === ArgType.BOOL ? typeof value !== "boolean" : !type || typeof value !== "string") throw invalid();
    values[arg] = String(value);
  }
  const { body, ...rest } = values;
  if (Buffer.byteLength(json) > (allowed.includes("body") ? 392 : 8) * 1024 ||
      (body && (Array.from(body).length > 65536 || Buffer.byteLength(JSON.stringify(rest)) > 8192))) throw invalid();
  if (navigation) {
    if (name !== "pr.search.open") {
      if (!values.number || !values.repo) throw invalid();
      try { values.repo = normalizeSlug(values.repo); } catch { throw invalid(); }
    }
    return values;
  }
  if (name.startsWith("thread.")) {
    if (!/^s-[^,\s]+$/.test(values.id ?? "") || (name === "thread.pin" && !values.pinned)) throw invalid();
    if (name === "thread.archive") values.archived = "true";
  } else {
    if (!values.number || !values["repo-slug"]) throw invalid();
    try { values["repo-slug"] = normalizeSlug(values["repo-slug"]); } catch { throw invalid(); }
    if (name === "pr.merge" || name === "pr.auto-merge") {
      if (values.off === "true" ? "method" in values || "head-sha" in values : !values.method || !isCommitSha(values["head-sha"] ?? "")) throw invalid();
    }
    if (name === "pr.checkbox" && !("text" in values)) throw invalid();
  }
  return values;
}

function outcome(name: string, json: string) {
  if (json && (name === "pr.merge" || name === "pr.revert")) {
    const value = JSON.parse(json) as Record<string, unknown>;
    if (name === "pr.merge") return JSON.stringify({ merged: value.merged === true, branchDeleted: value.branchDeleted === true });
    if (typeof value.number === "number" && value.number > 0) return JSON.stringify({ number: value.number });
  }
  return "null";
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
      if (!Object.hasOwn(catalog, command)) throw invalid();
      const spec = catalog[command as keyof typeof catalog];
      const { group } = spec;
      const check = () => {
        signal.throwIfAborted();
        if (!authorized(world, req, group)) throw new ConnectError("refused", Code.PermissionDenied);
      };
      check();
      const args = argumentsFor(command, req.argsJson);
      const key = command + JSON.stringify(args, Object.keys(args).sort());
      const calls = active.get(documentId) ?? new Set<string>();
      if (calls.has(key) || calls.size >= 8) throw new ConnectError("action pending", Code.FailedPrecondition);
      active.set(documentId, calls);
      calls.add(key);
      const run = (yes: boolean) => world.invoke(command, create(UiContextSchema, { origin: CallOrigin.PAGE }), args, yes, true, signal);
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
        if ("navigation" in spec) {
          const dataJson = navigateArtifact(world, caller, command, args);
          check();
          if (command === "pr.show" || command === "pr.diff.show") {
            yield { value: { case: "dataJson", value: dataJson } };
          } else if (group === "pr.tasks" || command === "pr.link.open") {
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
        yield { value: { case: "dataJson", value: outcome(command, typeof result === "string" ? "" : result.resultJson) } };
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

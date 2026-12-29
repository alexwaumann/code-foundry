/**
 * cf.read, cf.watch and cf.invoke of a page in a frame (stores/bridgeHost.ts): the calls of
 * ArtifactResources, which a self-contained page has as cfView, under the ids of the bridge's
 * calls. The page is named by its path alone (internal/store/page ArtifactDocument), so an edit
 * ends nothing here: the frame loads the page again.
 */
import { frameNonce, type CallId, type ResourceValue } from "@/lib/bridge";
import type { QuestionGate, ThreadPrompt } from "@/components/plugin/pageAction";
import type { SettledReply } from "@/api/pageAct";
import { ArtifactResources } from "./artifactResources";

/** A read, a watch or an action, as the bridge heard it. */
export type ResourceCall = { id: CallId; name: string; args: object } & (
  | { kind: "read" | "watch"; select?: unknown }
  | { kind: "invoke"; yes?: true; ask?: true }
);

/** The calls of one document in a frame. */
export interface FramedResources {
  /** An action runs: whoever passes it on knows that the user is in the page. */
  start: (call: ResourceCall) => void;
  /** Ends a read, a watch or an action, which answers nothing from then on. */
  stop: (id: CallId) => void;
  /** Resolves once the page was told all that has changed since `began` (Date.now() when the action began), of what `action` declares it changes if given, as PageWatches.settled, which takes the number of the action's `reply`. */
  settled: (began?: number, action?: string, reply?: SettledReply) => Promise<void>;
  /** The stream whose number the reply of an action may bring, as PageWatches.settleSession. */
  settleSession: () => string | undefined;
  close: () => void;
}

const starts = { read: "cf:view:read", invoke: "cf:view:invoke" } as const;
const ends = { read: "cf:view:cancelRead", watch: "cf:view:unwatchResource", invoke: "cf:view:cancelInvoke" } as const;

/** `answer` hears together what came together. `lost` hears that the page at `path` (PageAccess.path) is not trusted any more. Its actions run in `thread`, the one it belongs to ("" for none). */
export function framedResources(path: string, thread: string, answer: (values: ResourceValue[]) => void, lost: () => void, gate?: QuestionGate, prompt?: ThreadPrompt): FramedResources {
  let last = 0, presses = 0;
  const calls = new Map<number, { id: CallId; kind: ResourceCall["kind"] }>();
  const numbers = new Map<CallId, number>();
  const resources = new ArtifactResources({ path, artifactId: "", documentId: "" }, {
    // Another for every document: what its reads get while it is open ends with it.
    id: frameNonce(),
    press: () => ++presses,
    post: (data) => {
      type Value = Omit<ResourceValue, "id"> & { id: number };
      const one = data as Value & { values?: Value[] };
      const values = (one.values ?? [{ id: one.id, result: one.result }]).flatMap((value): ResourceValue[] => {
        const call = calls.get(value.id);
        if (!call) return [];
        if (call.kind !== "watch") forget(call.id);
        return [{ ...value, id: call.id }];
      });
      if (values.length) answer(values);
    },
  }, lost, { thread, ...(gate && { gate }), ...(prompt && { prompt }) });
  const forget = (id: CallId) => {
    calls.delete(numbers.get(id) ?? 0);
    numbers.delete(id);
  };
  return {
    start: ({ kind, id, name, args, ...options }) => {
      if (numbers.has(id)) return;
      const number = ++last;
      numbers.set(id, number);
      calls.set(number, { id, kind });
      const ask = { id: number, version: 1, command: name, args, ...options };
      // A watch goes as a list of one, the only way in for one.
      resources.receive(kind === "watch" ? { type: "cf:view:watchResources", watches: [ask] } : { type: starts[kind], ...ask });
    },
    stop: (id) => {
      const number = numbers.get(id);
      if (number === undefined) return;
      const kind = calls.get(number)?.kind ?? "read";
      forget(id);
      resources.receive({ type: ends[kind], id: number });
    },
    settled: (began, action, reply) => resources.settled(began, action, reply),
    settleSession: () => resources.settleSession(),
    close: () => {
      numbers.clear();
      calls.clear();
      resources.close();
    },
  };
}

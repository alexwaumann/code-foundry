/**
 * cf.read and cf.watch of a page in a frame (stores/bridgeHost.ts): the reads and watches of
 * ArtifactResources, which a self-contained page has as cfView, under the ids of the bridge's
 * calls. The page is named by its path alone (internal/store/page ArtifactDocument), so an edit
 * ends nothing here: the frame loads the page again.
 */
import { frameNonce, type CallId, type ResourceValue } from "@/lib/bridge";
import { ArtifactResources } from "./artifactResources";

/** A read or a watch, as the bridge heard it. */
export interface ResourceCall {
  kind: "read" | "watch";
  id: CallId;
  name: string;
  args: object;
  select?: unknown;
}

/** The reads and watches of one document in a frame. */
export interface FramedResources {
  start: (call: ResourceCall) => void;
  /** Ends a read or a watch, which answers nothing from then on. */
  stop: (id: CallId) => void;
  /** Resolves once the page was told all that has changed by now (PageWatches.settled). */
  settled: () => Promise<void>;
  close: () => void;
}

/** `answer` hears together what came together. `lost` hears that the page at `path` (PageAccess.path) is not trusted any more. */
export function framedResources(path: string, answer: (values: ResourceValue[]) => void, lost: () => void): FramedResources {
  let last = 0;
  const calls = new Map<number, { id: CallId; kind: ResourceCall["kind"] }>();
  const numbers = new Map<CallId, number>();
  const resources = new ArtifactResources({ path, artifactId: "", documentId: "" }, {
    // Another for every document: what its reads get while it is open ends with it.
    id: frameNonce(),
    present: () => false,
    post: (data) => {
      type Value = Omit<ResourceValue, "id"> & { id: number };
      const one = data as Value & { values?: Value[] };
      const values = (one.values ?? [{ id: one.id, result: one.result }]).flatMap((value): ResourceValue[] => {
        const call = calls.get(value.id);
        if (!call) return [];
        if (call.kind === "read") forget(call.id);
        return [{ ...value, id: call.id }];
      });
      if (values.length) answer(values);
    },
  }, lost);
  const forget = (id: CallId) => {
    calls.delete(numbers.get(id) ?? 0);
    numbers.delete(id);
  };
  return {
    start: ({ kind, id, name, args, select }) => {
      if (numbers.has(id)) return;
      const number = ++last;
      numbers.set(id, number);
      calls.set(number, { id, kind });
      resources.receive({ type: kind === "read" ? "cf:view:read" : "cf:view:watchResource", id: number, version: 1, command: name, args, select });
    },
    stop: (id) => {
      const number = numbers.get(id);
      if (number === undefined) return;
      const read = calls.get(number)?.kind === "read";
      forget(id);
      resources.receive({ type: read ? "cf:view:cancelRead" : "cf:view:unwatchResource", id: number });
    },
    settled: () => resources.settled(),
    close: () => {
      numbers.clear();
      calls.clear();
      resources.close();
    },
  };
}

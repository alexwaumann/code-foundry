// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { World } from "./world";

const REFUSED = {
  taken: "another term of the vocabulary is spelled or misheard like that already",
  unknown: "no such term in the vocabulary",
};

it("keeps the word list as the daemon does, and says no word of it", async () => {
  const world = new World();
  world.settings.update({ "dictation.enabled": "true" });
  const run = async (verb: string, args: Record<string, string>) => {
    try {
      const out = await world.invoke(`dictation.vocabulary.${verb}`, create(UiContextSchema, { origin: CallOrigin.CLI }), args);
      return typeof out === "string" ? out : out.message;
    } catch (err) {
      return ConnectError.from(err).rawMessage;
    }
  };

  expect(await run("add", { term: "kubectl", misheard: "cube cuttle\nkube control" })).toBe("added to the dictation vocabulary");
  await run("add", { term: "Wails", misheard: "whales" });
  await run("add", { term: "KUBECTL", misheard: "cube cutle" });
  expect(world.vocabulary.list().terms).toEqual([
    { spelling: "Wails", misheard: ["whales"], learned: false },
    { spelling: "KUBECTL", misheard: ["cube cuttle", "kube control", "cube cutle"], learned: false },
  ]);

  expect(await run("add", { term: "Whales" })).toBe(REFUSED.taken);
  expect(await run("add", { term: "Wails", replaces: "wails", misheard: "" })).toBe("changed in the dictation vocabulary");
  expect(await run("add", { term: "x", replaces: "none" })).toBe(REFUSED.unknown);
  expect(await run("add", { term: "?!" })).toBe("this cannot be in the vocabulary: a term needs a letter or a digit");
  expect(await run("remove", { term: "Kubectl" })).toBe("removed from the dictation vocabulary");
  expect(world.vocabulary.list().terms).toEqual([{ spelling: "Wails", misheard: [], learned: false }]);
});

it("learns a corrected name with its misheard form, and after a removal only from a new correction", async () => {
  const world = new World();
  world.settings.update({ "dictation.enabled": "true" });
  const learn = (written: string, edited: string) => world.vocabulary.learn([{ written, edited }]);
  const fix = ["Ask koval chick today.", "Ask Kowalczyk today."] as const;

  expect(learn("Ask her today.", "Ask him today.")).toEqual([]);
  expect(learn(...fix)).toEqual([{ after: { term: "Kowalczyk", misheard: ["koval chick"], learned: true } }]);
  expect(world.vocabulary.list().terms).toEqual([{ spelling: "Kowalczyk", misheard: ["koval chick"], learned: true }]);
  expect(learn(...fix)).toEqual([]);
  expect(learn("Ask koval check today.", fix[1])).toEqual([
    { after: { term: "Kowalczyk", misheard: ["koval chick", "koval check"], learned: true }, before: { term: "Kowalczyk", misheard: ["koval chick"], learned: true } },
  ]);

  expect(learn("Ask Zofia today.", "Ask Zofie today.")).toEqual([{ after: { term: "Zofie", misheard: [], learned: true } }]);
  expect(world.vocabulary.list().terms[0]).toEqual({ spelling: "Zofie", misheard: [], learned: true });

  await world.invoke("dictation.vocabulary.remove", create(UiContextSchema, { origin: CallOrigin.CLI }), { term: "kowalczyk" });
  expect(learn(...fix)).toEqual([]);
  expect(learn("Ask koval chick now.", "Ask Kowalczyk now.")).toEqual([{ after: { term: "Kowalczyk", misheard: ["koval chick"], learned: true } }]);
  world.settings.update({ "dictation.learn_corrections": "false" });
  expect(learn("Ask Marcus Webb.", "Ask Mareks Webb.")).toEqual([]);
});

it("dictation.learn reads the window's texts and says only what the list took", async () => {
  const world = new World();
  world.settings.update({ "dictation.enabled": "true" });
  const window = create(UiContextSchema, { activeView: "thread" });
  const learn = async (corrections: string) => {
    try {
      const out = await world.invoke("dictation.learn", window, { corrections });
      return typeof out === "string" ? out : { message: out.message, json: JSON.parse(out.resultJson) as unknown };
    } catch (err) {
      return ConnectError.from(err).rawMessage;
    }
  };
  expect(await learn("Ask koval chick")).toBe('corrections: want a JSON list of {"written": "...", "edited": "..."}');
  expect(await learn(JSON.stringify([{ written: "Ask koval chick today.", edited: "Ask Kowalczyk today." }]))).toEqual({ message: "learned 1 term", json: { items: [{ after: { term: "Kowalczyk", misheard: ["koval chick"], learned: true } }] } });
  expect(await learn("[]")).toEqual({ message: "learned nothing", json: { items: [] } });
});

it("takes back what dictation.learn learned with its undo, unless the term has changed since", async () => {
  const world = new World();
  world.settings.update({ "dictation.enabled": "true", "dictation.learn_corrections": "true" });
  const window = create(UiContextSchema, { activeView: "thread" });
  const invoke = async (name: string, args: Record<string, string>) => {
    const out = await world.invoke(name, window, args);
    if (typeof out === "string") throw new Error("expected a result");
    return out;
  };
  const learn = (written: string) => invoke("dictation.learn", { corrections: JSON.stringify([{ written, edited: "Ask Kowalczyk today." }]) });
  const undo = async (undoJson: string | undefined) => {
    const { undoId, label } = JSON.parse(undoJson ?? "{}") as { undoId: string; label: string };
    expect(label).toBe("Learned from your corrections");
    return JSON.parse((await invoke("undo.run", { undo: undoId })).resultJson) as { done: string[]; refused: { error: string }[] };
  };
  const first = await learn("Ask koval chick today.");
  const second = await learn("Ask koval check today.");
  expect(await undo(second.undoJson)).toMatchObject({ done: ["1"], refused: [] });
  expect(world.vocabulary.list().terms).toEqual([{ spelling: "Kowalczyk", misheard: ["koval chick"], learned: true }]);
  world.vocabulary.add({ spelling: "Kowalczyk", misheard: [], learned: false });
  const ran = await undo(first.undoJson);
  expect(ran.done).toEqual([]);
  expect(ran.refused[0]?.error).toBe("the word has changed since");
  expect(world.vocabulary.list().terms).toEqual([{ spelling: "Kowalczyk", misheard: ["koval chick"], learned: false }]);
});

it("puts a removed word back where it was with its undo", async () => {
  const world = new World();
  world.settings.update({ "dictation.enabled": "true" });
  const window = create(UiContextSchema, { activeView: "thread" });
  for (const term of ["kubectl", "Wails", "tmux"]) world.vocabulary.add({ spelling: term, misheard: [], learned: false });
  const before = world.vocabulary.list();
  const out = await world.invoke("dictation.vocabulary.remove", window, { term: "wails" });
  if (typeof out === "string") throw new Error("expected a result");
  const { undoId, label } = JSON.parse(out.undoJson ?? "{}") as { undoId: string; label: string };
  expect(label).toBe("Removed a word from the vocabulary");
  await world.invoke("undo.run", window, { undo: undoId });
  expect(world.vocabulary.list()).toEqual(before);
});

import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { parseDialog, useWindowDialog } from "./windowDialog";
import type { DialogResult } from "@/pagelib/view";

const spec = { id: "review", title: "Review", kind: "compose", confirm: "Submit", draftContext: "previous",
  choices: [{ id: "comment", label: "Comment" }, { id: "approve", label: "Approve", optionalText: true }] };
const initial = { choice: "approve", checked: false, text: "" };
const args = { spec, initial };

it("accepts bounded, unambiguous prompts and rejects invalid selections", () => {
  expect(parseDialog(args)?.initial).toEqual(initial);
  for (const invalid of [
    { title: "bad\nname" }, { note: "\u202ehidden" }, { choices: [...spec.choices, ...spec.choices] },
    { choices: [{ id: "approve", label: "Approve", disabled: true }] }, { choices: false },
    { kind: "html" }, { kind: "confirm" }, { checkbox: { label: 42 } }, { markdown: "yes" },
  ]) expect(parseDialog({ spec: { ...spec, ...invalid }, initial })).toBeNull();
  expect(parseDialog({ spec, initial: { checked: true } })).toBeNull();
  expect(parseDialog({ spec, initial: { text: "a".repeat(131073) } })).toBeNull();
  expect(parseDialog({ spec: { ...spec, id: "bad/name" }, initial })).toBeNull();
  // What is written is kept under the id, which only a draft needs.
  const { id: _, draftContext: __, ...bare } = spec;
  expect(parseDialog({ spec: { ...bare, draftContext: "previous" }, initial })).toBeNull();
  expect(parseDialog({ spec: bare, initial })).not.toBeNull();
  // As it was written when a dialog was registered under a name.
  expect(parseDialog({ spec: "review", initial })).toBeNull();
});

it("keeps cancelled drafts private to the tab until confirmed and releases the window on abort", async () => {
  const a = renderHook(() => useWindowDialog("alpha", "alpha", "one", 1));
  const b = renderHook(() => useWindowDialog("beta", "beta", "two", 1));
  const controller = new AbortController();
  let result!: Promise<DialogResult>;
  act(() => { result = a.result.current.open(args, controller.signal); });
  const value = { ...initial, text: "A private draft 🦊" };
  a.result.current.request?.save(value);
  await expect(b.result.current.open(args, controller.signal)).resolves.toMatchObject({ ok: false });
  act(() => { controller.abort(); });
  await expect(result).resolves.toEqual({ ok: false, code: "cancelled", error: "this call was cancelled", discarded: false, draftSaved: true });
  const signal = new AbortController().signal;
  act(() => { void b.result.current.open(args, signal); });
  expect(b.result.current.request?.initial.text).toBe("");
  b.unmount();
  act(() => { result = a.result.current.open({ initial, spec: { ...spec, draftContext: "current" } }, signal); });
  expect(a.result.current.request).toMatchObject({ initial: value, previous: "previous" });
  act(() => { a.result.current.request?.finish(value); });
  await expect(result).resolves.toEqual({ ok: true, data: value });
  act(() => { void a.result.current.open(args, signal); });
  expect(a.result.current.request?.initial).toEqual(initial);
  a.unmount();
});

it("tells a closed dialog as the user's no, with what became of the draft", async () => {
  const { result: hook, unmount } = renderHook(() => useWindowDialog("gamma", "gamma", "one", 1));
  const signal = new AbortController().signal;
  const said = { ok: false, code: "declined", error: "the user declined" };
  const open = () => {
    let result!: Promise<DialogResult>;
    act(() => { result = hook.current.open(args, signal); });
    return result;
  };
  let result = open();
  hook.current.request?.save({ ...initial, text: "Half a thought" });
  act(() => { hook.current.request?.finish(); });
  await expect(result).resolves.toEqual({ ...said, draftSaved: true, discarded: false });
  result = open();
  expect(hook.current.request?.initial.text).toBe("Half a thought");
  act(() => { hook.current.request?.finish(undefined, true); });
  await expect(result).resolves.toEqual({ ...said, draftSaved: false, discarded: true });
  unmount();
});

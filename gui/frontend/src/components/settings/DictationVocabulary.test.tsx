import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConnectError, Code } from "@connectrpc/connect";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DictationTermView } from "@/api/dictation";

vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));
const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand, listCommands: () => Promise.resolve([]) }));

const { fakeDictation } = await import("@/test/dictation");
const { setAddingTerm, useDictationVocabularyStore } = await import("@/stores/dictationVocabulary");
const { showView, useViewsStore } = await import("@/stores/views");
const { DictationVocabularyRow, TERMS_SHOWN } = await import("./DictationVocabulary");

Element.prototype.scrollIntoView = vi.fn(); // jsdom has none

const term = (spelling: string, misheard: string[] = [], learned = false): DictationTermView => ({ spelling, misheard, learned });
const LIST = [term("kubectl", ["cube cuttle", "kube control"]), term("Wails", ["whales"], true), term("worktree")];

async function mount(terms: DictationTermView[] = LIST) {
  fakeDictation.publishTerms(terms);
  render(<StrictMode><DictationVocabularyRow /></StrictMode>);
  await waitFor(() => {
    expect(useDictationVocabularyStore.getState().terms).toEqual(terms);
  });
}

const rows = () => screen.queryAllByTestId("dictation-term").map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent));
const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const button = (name: string) => screen.getByRole("button", { name });
const asked = () => invokeCommand.mock.calls.map((c) => [c[0], c[2]] as unknown);

beforeEach(() => {
  invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
});
afterEach(async () => {
  cleanup();
  await act(async () => Promise.resolve());
  fakeDictation.reset();
  vi.clearAllMocks();
});

it("lists the terms with what each is misheard as, a learned one marked", async () => {
  await mount();
  expect(rows()).toEqual([["kubectl", "cube cuttle, kube control", ""], ["Wails", "whales", "Learned"], ["worktree", "", ""]]);
  act(() => {
    fakeDictation.publishTerms([]);
  });
  // An empty list is the row alone.
  await waitFor(() => {
    expect(screen.queryByRole("table")).toBeNull();
  });
  expect(button("Add term")).toBeTruthy();
});

it("adds a term, and Escape in the form is not the sheet's", async () => {
  await mount([]);
  const keys = vi.fn();
  document.body.addEventListener("keydown", keys);
  fireEvent.click(button("Add term"));
  expect(button("Add").hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(field("Spell as"), { key: "Escape" });
  expect(screen.queryByTestId("dictation-term-form")).toBeNull();
  expect(keys).not.toHaveBeenCalled();
  document.body.removeEventListener("keydown", keys);

  fireEvent.click(button("Add term"));
  fireEvent.change(field("Spell as"), { target: { value: "kubectl" } });
  fireEvent.change(field("Misheard as"), { target: { value: " cube cuttle,, kube control ," } });
  fireEvent.keyDown(field("Misheard as"), { key: "Enter" });
  await waitFor(() => {
    expect(screen.queryByTestId("dictation-term-form")).toBeNull();
  });
  expect(asked()).toEqual([["dictation.vocabulary.add", { term: "kubectl", misheard: "cube cuttle\nkube control" }]]);
});

it("edits a term in its place; no form left is sent as none", async () => {
  await mount();
  fireEvent.click(button("Edit Wails"));
  expect([field("Spell as").value, field("Misheard as").value]).toEqual(["Wails", "whales"]);
  fireEvent.change(field("Spell as"), { target: { value: "Wails v3" } });
  fireEvent.change(field("Misheard as"), { target: { value: "" } });
  fireEvent.click(button("Save"));
  await waitFor(() => {
    expect(screen.queryByTestId("dictation-term-form")).toBeNull();
  });
  expect(asked()).toEqual([["dictation.vocabulary.edit", { term: "Wails", spelling: "Wails v3", misheard: "" }]]);
});

it("keeps the form with the daemon's reason when it refuses", async () => {
  await mount();
  invokeCommand.mockRejectedValue(new ConnectError("another term of the vocabulary is spelled or misheard like that already", Code.FailedPrecondition));
  fireEvent.click(button("Add term"));
  fireEvent.change(field("Spell as"), { target: { value: "whales" } });
  fireEvent.click(button("Add"));
  expect((await screen.findByRole("alert")).textContent).toBe("Another term of the vocabulary is spelled or misheard like that already");
  expect(field("Spell as").value).toBe("whales");
  fireEvent.change(field("Spell as"), { target: { value: "Whale" } });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("removes a term", async () => {
  await mount();
  fireEvent.click(button("Remove worktree"));
  await waitFor(() => {
    expect(asked()).toEqual([["dictation.vocabulary.remove", { term: "worktree" }]]);
  });
});

it("shows a long list's newest terms until asked", async () => {
  await mount(Array.from({ length: TERMS_SHOWN + 3 }, (_, i) => term(`term${String(i)}`)));
  expect(rows()).toHaveLength(TERMS_SHOWN);
  fireEvent.click(button(`Show all ${String(TERMS_SHOWN + 3)} terms`));
  expect(rows()).toHaveLength(TERMS_SHOWN + 3);
});

it("opens with the form for dictation.vocabulary.add, and forgets list and form once off screen", async () => {
  expect(showView("dictation.vocabulary.add")).toBe(true);
  await waitFor(() => {
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "dictation" });
  });
  await mount();
  expect(within(screen.getByTestId("dictation-term-form")).getAllByRole("textbox")).toHaveLength(2);
  await waitFor(() => {
    expect(document.activeElement).toBe(field("Spell as"));
  });
  cleanup();
  await waitFor(() => {
    expect(useDictationVocabularyStore.getState()).toEqual({ terms: null, adding: false });
  });
  expect(fakeDictation.termsWatched).toBe(false);
  setAddingTerm(false);
});

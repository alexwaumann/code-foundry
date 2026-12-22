// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dictationSnap, fakeDictation } from "@/test/dictation";
import { resetDictationForTests, useDictationStore } from "@/stores/dictation";
import { useSettingsStore } from "@/stores/settings";
import { usePageDictation } from "./usePageDictation";
import ComposeDialog from "./ComposeDialog";

vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));

beforeEach(() => {
  useSettingsStore.setState({ snapshot: { values: { "dictation.enabled": "true" }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
  const snapshot = dictationSnap();
  fakeDictation.publish(snapshot);
  useDictationStore.setState({ snapshot });
});
afterEach(() => {
  cleanup();
  resetDictationForTests();
  fakeDictation.reset();
  useSettingsStore.setState({ snapshot: null });
});

function setup() {
  const controller = new AbortController();
  const answer = vi.fn();
  function Host() {
    const { start, request } = usePageDictation("Test plugin");
    return <>
      <button onClick={() => { void start(controller.signal).then(answer); }}>Open</button>
      {request && <ComposeDialog {...request} />}
    </>;
  }
  render(<Host />);
  fireEvent.click(screen.getByText("Open"));
  return { answer, controller };
}

it("requires the user's mic action and shares only approved text, including the last phrase", async () => {
  const { answer } = setup();
  expect(fakeDictation.calls).toEqual([]);
  fireEvent.click(screen.getByTestId("dictation-mic"));
  await screen.findByTestId("dictation-pill");
  act(() => { fakeDictation.phrase("Review"); });
  await screen.findByDisplayValue("Review");
  expect(answer).not.toHaveBeenCalled();
  fakeDictation.setFlushPhrase("complete.");
  await waitFor(() => { expect(screen.getByTestId<HTMLButtonElement>("page-submit").disabled).toBe(false); });
  fireEvent.pointerDown(screen.getByTestId("page-submit"));
  fireEvent.pointerUp(screen.getByTestId("page-submit"));
  fireEvent.click(screen.getByTestId("page-submit"));
  await waitFor(() => { expect(answer).toHaveBeenCalledExactlyOnceWith({ ok: true, data: { text: "Review complete." } }); });
});

it("withdraws the dialog and discards unapproved text on detach", async () => {
  const { answer, controller } = setup();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Private phrase" } });
  await act(async () => { controller.abort(); await Promise.resolve(); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(answer).toHaveBeenCalledExactlyOnceWith({ ok: false, code: "cancelled", error: "this call was cancelled" });
});

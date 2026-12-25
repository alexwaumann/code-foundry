import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Send } from "lucide-react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));

const { fakeDictation, dictationSnap, typeOver } = await import("@/test/dictation");
const { resetDictationForTests } = await import("@/stores/dictation");
const { useSettingsStore } = await import("@/stores/settings");
const { PanelComposer } = await import("./PanelComposer");

beforeEach(() => {
  useSettingsStore.setState({ snapshot: { values: { "dictation.enabled": "true", "dictation.learn_corrections": "true" }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
});
afterEach(() => {
  cleanup();
  resetDictationForTests();
  fakeDictation.reset();
  useSettingsStore.setState({ snapshot: null });
});

function Ask({ onSubmit }: { onSubmit: () => Promise<boolean> }) {
  const [text, setText] = useState("");
  return (
    <PanelComposer
      ariaLabel="Ask"
      label="Ask"
      text={text}
      onTextChange={setText}
      placeholder=""
      hint=""
      submitKey="enter"
      submit={{ label: "Ask", icon: Send, className: "", disabled: false, busy: false }}
      onSubmit={onSubmit}
      locked={false}
      focusRequest={0}
      onClose={vi.fn()}
      testIds={{ root: "ask", input: "ask-input", hint: "ask-hint", cancel: "ask-cancel", submit: "ask-submit" }}
    />
  );
}

it("sending hands over what the user corrected in the dictated text, the last phrase included", async () => {
  fakeDictation.publish(dictationSnap());
  fakeDictation.setFlushPhrase("Today.");
  const onSubmit = vi.fn(() => Promise.resolve(false));
  render(<Ask onSubmit={onSubmit} />);
  const input = screen.getByTestId<HTMLTextAreaElement>("ask-input");
  fireEvent.click(await screen.findByTestId("dictation-mic"));
  await screen.findByTestId("dictation-pill");
  act(() => {
    fakeDictation.phrase("Ask Kovalchik.");
  });
  await vi.waitFor(() => {
    expect(input.value).toBe("Ask Kovalchik.");
  });
  typeOver(input, "Kovalchik", "Kowalczyk");
  fireEvent.keyDown(input, { key: "Enter" });
  await vi.waitFor(() => {
    expect(onSubmit).toHaveBeenCalled();
  });
  expect(input.value).toBe("Ask Kowalczyk. Today.");
  expect(fakeDictation.corrections).toEqual([{ written: "Ask Kovalchik. Today.", edited: "Ask Kowalczyk. Today." }]);
});

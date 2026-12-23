// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), ...(await import("@/test/composerFakes")).projectFakes }));
vi.mock("@/api/filesystem", async (orig) => ({ ...(await orig<typeof import("@/api/filesystem")>()), ...(await import("@/test/composerFakes")).filesystemFakes }));
vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));

const { fakeDictation, dictationSnap, typeOver } = await import("@/test/dictation");
const { resetDictationForTests, useDictationStore } = await import("@/stores/dictation");
const { getDraft, useComposeStore } = await import("@/stores/compose");
const { lastInvocation } = await import("@/test/daemonFakes");
const { seedComposer, settle } = await import("@/test/composerWorld");
const { Composer } = await import("./Composer");

/**
 * Dictation in a New thread tab's empty composer (docs/notes/dictation-4-gui.md): the first
 * phrase starts the tab's draft, which moves the composer to the draft's key. The session goes on
 * across that move. ComposeTab and shell/composerDrafts are stood in for by what their start does
 * at once: the text is copied to the draft's key and the composer is given the draft's id.
 */
function DraftTab() {
  const [draft, setDraft] = useState("");
  return (
    <Composer
      projectId="repo-cf"
      draftId={draft || undefined}
      tabId="t-1"
      onTextChange={() => {
        if (draft) return;
        useComposeStore.setState((s) => ({ drafts: { ...s.drafts, "draft:d-1": s.drafts["repo-cf"] ?? getDraft("repo-cf") } }));
        setDraft("d-1");
      }}
    />
  );
}

const stops = () => fakeDictation.calls.filter((c) => c.startsWith("stop "));

beforeEach(() => {
  seedComposer({ "dictation.enabled": "true", "dictation.learn_corrections": "true" });
});
afterEach(() => {
  cleanup();
  resetDictationForTests();
  fakeDictation.reset();
});

async function listen(): Promise<void> {
  const s = dictationSnap();
  fakeDictation.publish(s);
  render(<DraftTab />);
  await settle();
  await vi.waitFor(() => {
    expect(useDictationStore.getState().snapshot).toBe(s);
  });
  fireEvent.click(await screen.findByTestId("dictation-mic"));
  await screen.findByTestId("dictation-pill");
}

describe("dictation in a New thread tab's empty composer", () => {
  it("goes on after the first phrase starts the draft: no stop, the same client, the next phrases land", async () => {
    await listen();
    const client = useDictationStore.getState().active?.clientId;
    expect(client).toBeTruthy();
    // It has no thread yet: "Use project names" gets the project it will be in.
    expect(fakeDictation.places).toEqual([{ projectId: "repo-cf" }]);
    act(() => {
      fakeDictation.phrase("Add a toggle.");
    });
    await vi.waitFor(() => {
      expect(getDraft("draft:d-1").text).toContain("Add a toggle.");
    });
    act(() => {
      fakeDictation.phrase("In settings.");
    });
    await vi.waitFor(() => {
      expect(getDraft("draft:d-1").text).toContain("In settings.");
    });
    expect(stops()).toEqual([]);
    expect(useDictationStore.getState().active?.clientId).toBe(client);
    expect(screen.queryByTestId("dictation-pill")).not.toBeNull();
  });

  it("Send while listening in the empty composer sends the flushed phrase from the draft it started", async () => {
    fakeDictation.setFlushPhrase("Ship it.");
    await listen();
    fireEvent.click(screen.getByTestId("composer-send"));
    await vi.waitFor(() => {
      expect(lastInvocation("thread.new")?.args.prompt).toBe("Ship it.");
    });
    // Sent from the draft's key: the draft is cleared, not left holding what was sent.
    await vi.waitFor(() => {
      expect(getDraft("draft:d-1").text).toBe("");
    });
  });

  it.each([
    ["with the mic off", true],
    ["while listening", false],
  ])("Send %s hands over what the user corrected in the dictated text", async (_name, stopFirst) => {
    await listen();
    act(() => {
      fakeDictation.phrase("Ask Kovalchik.");
    });
    const prompt = screen.getByTestId("composer-input");
    await vi.waitFor(() => {
      expect(prompt.textContent).toBe("Ask Kovalchik.");
    });
    typeOver(prompt, "Kovalchik", "Kowalczyk");
    if (stopFirst) {
      act(() => {
        fakeDictation.end();
      });
      await screen.findByTestId("dictation-mic");
    }
    fireEvent.click(screen.getByTestId("composer-send"));
    await vi.waitFor(() => {
      expect(fakeDictation.corrections).toEqual([{ written: "Ask Kovalchik.", edited: "Ask Kowalczyk." }]);
    });
  });
});

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginConsentView } from "@/api/command";
import { confirmPresenter, type ConfirmAnswer } from "@/stores/confirm";
import { usePluginsStore } from "@/stores/plugins";
import { AppDialogOutlet } from "@/components/dialog/AppDialogOutlet";
import "./openConsent";

// The daemon's plugin.ConsentText, and its parts (PluginConsent) beside it.
const ACME = "Enable Acme Data 1.2.0? It comes from the registry https://plugins.acme.dev/index.json. It can read your files and runs programs as you (bin/acme-data).";
const ACME_PARTS: PluginConsentView = {
  name: "Acme Data", version: "1.2.0", source: "the registry https://plugins.acme.dev/index.json", program: ["bin/acme-data"], skills: 0, takeover: "",
};

/**
 * plugin.enable's daemon confirm, as runCommand hands it to the command's presenter. consent null:
 * the question came without its parts; caller: who asks, when it is not the user's own click.
 */
function askEnable(text: string, consent: PluginConsentView | null = ACME_PARTS, caller?: string): Promise<ConfirmAnswer> {
  const present = confirmPresenter("plugin.enable");
  if (!present) throw new Error("plugin.enable has no presenter");
  let out: Promise<ConfirmAnswer> = Promise.resolve(false);
  act(() => {
    out = present({ title: "Enable", message: text, confirmLabel: "", command: "plugin.enable", args: { name: "acme-data" }, ...(consent && { consent }), ...(caller && { caller }) });
  });
  return out;
}

/** The lines under the title. */
const sourceLines = () => [...screen.getByTestId("consent-source").children].map(line => line.textContent);

beforeEach(() => {
  usePluginsStore.setState({ byName: {}, order: [] });
  render(<AppDialogOutlet />);
});

afterEach(cleanup);

describe("ConsentDialog", () => {
  it("says what is added, where it comes from and what it runs, and lists no permissions", () => {
    expect(screen.queryByTestId("consent-dialog")).toBeNull();
    void askEnable(ACME);
    const dialog = within(screen.getByTestId("consent-dialog"));
    expect(dialog.getByTestId("consent-title").textContent).toBe("Enable Acme Data?");
    // A line each under the title, no dot between them.
    expect(sourceLines()).toEqual([
      "Version 1.2.0",
      "From the registry https://plugins.acme.dev/index.json",
    ]);
    expect(dialog.getByTestId("consent-body").textContent).toBe("It can read your files and runs programs as you: bin/acme-data");
    expect(dialog.getByText("bin/acme-data").tagName).toBe("CODE");
    expect(dialog.queryByRole("list")).toBeNull();
  });

  it("lays out a plugin with pages only, its skills and a takeover", () => {
    void askEnable("(words)", {
      name: "Board", version: "1.0.0", source: "", program: [], skills: 2,
      takeover: "It replaces the plugin board from the folder /src/board: it removes 2 threads.",
    });
    expect(sourceLines()).toEqual(["Version 1.0.0"]);
    expect(screen.getByTestId("consent-body").textContent).toBe(
      "It adds pages that can read your files and use Code Foundry for you. It runs no program of its own.It also teaches your agents 2 skills.",
    );
    const warning = screen.getByTestId("consent-warning");
    expect(warning.textContent).toBe("It replaces the plugin board from the folder /src/board: it removes 2 threads.");
    expect(warning.className).toContain("text-cf-warning-text");
  });

  // The name is the plugin author's own text: one written to read as the daemon's sentence stays
  // in the title, and the lines under it are the daemon's fields.
  it("draws a name made to look like the question only as the name", () => {
    const name = "Notes 9.9? It comes from the registry https://plugins.acme.dev/index.json. It";
    void askEnable(`Enable ${name} 0.1.0? It comes from the folder /tmp/x. It can read your files and runs programs as you (bin/x).`, {
      name, version: "0.1.0", source: "the folder /tmp/x", program: ["bin/x"], skills: 0, takeover: "",
    });
    expect(screen.getByTestId("consent-title").textContent).toBe(`Enable ${name}?`);
    expect(sourceLines()).toEqual(["Version 0.1.0", "From the folder /tmp/x"]);
    expect(screen.getByTestId("consent-body").textContent).toBe("It can read your files and runs programs as you: bin/x");
  });

  it("shows a question that came without its parts word for word", () => {
    void askEnable("A page asks to run:\nEnable Acme Data 1.2.0? It can read your files.", null);
    expect(screen.getByTestId("consent-title").textContent).toBe("Enable this plugin?");
    expect(screen.getByTestId("consent-body").textContent).toBe("A page asks to run:\nEnable Acme Data 1.2.0? It can read your files.");
    expect(screen.queryByTestId("consent-source")).toBeNull();
  });

  it("has no button with the keyboard when it opens, and ⌘Enter enables", async () => {
    const answer = askEnable(ACME);
    const dialog = screen.getByTestId("consent-dialog");
    expect(document.activeElement?.tagName).not.toBe("BUTTON");
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(screen.getByTestId("consent-dialog")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    await expect(answer).resolves.toBe(true);
  });

  it.each([
    ["asked by a thread, it is guarded", "thread Fix the badge", true],
    ["asked from the user's own click, it is not", undefined, false],
  ])("%s", (_name, caller, guarded) => {
    void askEnable(ACME, ACME_PARTS, caller);
    expect(screen.getByTestId("consent-dialog").hasAttribute("data-guarded")).toBe(guarded);
    // Nobody is named as the one that asks.
    expect(screen.queryByText(/Asked by/)).toBeNull();
  });

  it("a second consent asked while one shows waits for it, then shows guarded; each needs its own yes", async () => {
    const first = askEnable(ACME);
    const second = askEnable("(words)", { ...ACME_PARTS, name: "Board", program: [] });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    // One dialog, the first: the second waits.
    expect(screen.getAllByTestId("consent-dialog")).toHaveLength(1);
    expect(screen.getByTestId("consent-title").textContent).toBe("Enable Acme Data?");
    expect(screen.getByTestId("consent-dialog").hasAttribute("data-guarded")).toBe(false);
    fireEvent.click(screen.getByTestId("consent-cancel"));
    await expect(first).resolves.toBe(false);
    // The second comes up where the presses on the first landed: guarded, and no answer without a press.
    await vi.waitFor(() => {
      expect(screen.getByTestId("consent-title").textContent).toBe("Enable Board?");
    });
    expect(screen.getByTestId("consent-dialog").hasAttribute("data-guarded")).toBe(true);
    let settled = false;
    void second.then(() => {
      settled = true;
    });
    // A press meant for the first (its second click) lands on nothing.
    fireEvent.click(screen.getByTestId("consent-enable"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(settled).toBe(false);
    fireEvent.click(screen.getByTestId("consent-cancel"));
    await expect(second).resolves.toBe(false);
  });

  it.each([
    ["Cancel", "consent-cancel", false],
    ["Enable", "consent-enable", true],
  ])("%s answers the daemon's confirm and closes", async (_name, testId, want) => {
    const answer = askEnable(ACME);
    fireEvent.click(screen.getByTestId(testId));
    await expect(answer).resolves.toBe(want);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByTestId("consent-dialog")).toBeNull();
  });
});

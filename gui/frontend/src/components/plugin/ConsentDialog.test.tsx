import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confirmPresenter, type ConfirmAnswer } from "@/stores/confirm";
import { requestConsent, useConsentStore } from "@/stores/pluginConsent";
import { usePluginsStore } from "@/stores/plugins";
import { ConsentDialog } from "./ConsentDialog";

// The daemon's plugin.ConsentText.
const ACME = "Enable Acme Data 1.2.0? It comes from the registry https://plugins.acme.dev/index.json. It can read your files and runs programs as you (bin/acme-data).";

/** plugin.enable's daemon confirm, as runCommand hands it to the command's presenter. */
function askEnable(text: string, name = "acme-data"): Promise<ConfirmAnswer> {
  const present = confirmPresenter("plugin.enable");
  if (!present) throw new Error("plugin.enable has no presenter");
  let out: Promise<ConfirmAnswer> = Promise.resolve(false);
  act(() => {
    out = present({ title: "Enable", message: text, confirmLabel: "", command: "plugin.enable", args: { name } });
  });
  return out;
}

beforeEach(() => {
  useConsentStore.setState({ pending: null });
  usePluginsStore.setState({ byName: {}, order: [] });
});

afterEach(cleanup);

describe("ConsentDialog", () => {
  it("says what is added, where it comes from and what it runs, and lists no permissions", () => {
    render(<ConsentDialog />);
    expect(screen.queryByTestId("consent-dialog")).toBeNull();
    void askEnable(ACME);
    const dialog = within(screen.getByTestId("consent-dialog"));
    expect(dialog.getByTestId("consent-title").textContent).toBe("Enable Acme Data?");
    // A line each under the title, no dot between them.
    expect([...dialog.getByTestId("consent-source").children].map(line => line.textContent)).toEqual([
      "Version 1.2.0",
      "From the registry https://plugins.acme.dev/index.json",
    ]);
    expect(dialog.getByTestId("consent-body").textContent).toBe("It can read your files and runs programs as you: bin/acme-data");
    expect(dialog.getByText("bin/acme-data").tagName).toBe("CODE");
    expect(dialog.queryByRole("list")).toBeNull();
  });

  it("keeps a takeover warning as a line in the warning colour, and an unfamiliar question word for word", () => {
    render(<ConsentDialog />);
    void askEnable(ACME + "\nIt replaces the plugin acme-data from the folder /src/acme: it removes 2 threads.");
    const warning = screen.getByTestId("consent-warning");
    expect(warning.textContent).toBe("It replaces the plugin acme-data from the folder /src/acme: it removes 2 threads.");
    expect(warning.className).toContain("text-cf-warning-text");
    void askEnable("Something new to agree to.");
    expect(screen.getByTestId("consent-title").textContent).toBe("Enable this plugin?");
    expect(screen.getByText("Something new to agree to.")).toBeTruthy();
    expect(screen.queryByTestId("consent-source")).toBeNull();
  });

  it("has no button with the keyboard when it opens, and ⌘Enter enables", async () => {
    render(<ConsentDialog />);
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
    render(<ConsentDialog />);
    act(() => { void requestConsent({ text: ACME, ...(caller ? { caller } : {}) }); });
    expect(screen.getByTestId("consent-dialog").hasAttribute("data-guarded")).toBe(guarded);
    // Nobody is named as the one that asks.
    expect(screen.queryByText(/Asked by/)).toBeNull();
  });

  it.each([
    ["Cancel", "consent-cancel", false],
    ["Enable", "consent-enable", true],
  ])("%s answers the daemon's confirm and closes", async (_name, testId, want) => {
    render(<ConsentDialog />);
    const answer = askEnable(ACME);
    fireEvent.click(screen.getByTestId(testId));
    await expect(answer).resolves.toBe(want);
    expect(screen.queryByTestId("consent-dialog")).toBeNull();
  });
});

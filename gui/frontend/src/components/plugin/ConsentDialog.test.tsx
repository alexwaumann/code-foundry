import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confirmPresenter } from "@/stores/confirm";
import { useConsentStore } from "@/stores/pluginConsent";
import { usePluginsStore } from "@/stores/plugins";
import { ConsentDialog } from "./ConsentDialog";

// The daemon's plugin.ConsentText.
const ACME = "Enable Acme Data 1.2.0? It comes from the registry https://plugins.acme.dev/index.json. It can read your files and runs programs as you (bin/acme-data).";

/** plugin.enable's daemon confirm, as runCommand hands it to the command's presenter. */
function askEnable(text: string, name = "acme-data"): Promise<boolean> {
  const present = confirmPresenter("plugin.enable");
  if (!present) throw new Error("plugin.enable has no presenter");
  let out: Promise<boolean> = Promise.resolve(false);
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
  it("says what is added, where it comes from and that it runs programs, and lists no permissions", () => {
    render(<ConsentDialog />);
    expect(screen.queryByTestId("consent-dialog")).toBeNull();
    void askEnable(ACME);
    const dialog = within(screen.getByTestId("consent-dialog"));
    expect(dialog.getByTestId("consent-title").textContent).toBe("Enable Acme Data?");
    expect(dialog.getByText("Version 1.2.0")).toBeTruthy();
    expect(dialog.getByText("It comes from the registry https://plugins.acme.dev/index.json. It can read your files and runs programs as you (bin/acme-data).")).toBeTruthy();
    expect(dialog.queryByRole("list")).toBeNull();
  });

  it("keeps a takeover warning and an unfamiliar question word for word", () => {
    render(<ConsentDialog />);
    void askEnable(ACME + "\nIt replaces the plugin acme-data from the folder /src/acme: it removes 2 threads.");
    expect(screen.getByText(/removes 2 threads/)).toBeTruthy();
    void askEnable("Something new to agree to.");
    expect(screen.getByTestId("consent-title").textContent).toBe("Enable this plugin?");
    expect(screen.getByText("Something new to agree to.")).toBeTruthy();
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

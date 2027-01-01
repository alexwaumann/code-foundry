import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegistryView } from "@/api/plugin";
import type { DialogResult } from "@/lib/dialogResult";
import { usePluginRegistryStore } from "@/stores/pluginRegistry";
import { useSettingsStore } from "@/stores/settings";

const m = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/stores/settings", async (orig) => ({ ...(await orig<typeof import("@/stores/settings")>()), saveSettings: m.save }));

const { PluginRegistries } = await import("./openPluginDialogs");
const { openDialog } = await import("@/lib/openDialog");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { registryUrl } = await import("./registry");

const KEY = "plugins.registries";
const registry = (o: Partial<RegistryView> & { url: string }): RegistryView => ({ fetchedAtMs: null, cached: false, error: "", plugins: 2, issues: [], ...o });

function setItems(items: string[]): void {
  useSettingsStore.setState({ snapshot: { values: { [KEY]: JSON.stringify(items) }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
}

beforeEach(() => {
  m.save.mockReset();
  m.save.mockResolvedValue({ ok: true });
  setItems(["acme/plugins", "https://plugins.example.com/index.json"]);
  usePluginRegistryStore.setState({
    browse: {
      platform: "",
      entries: [],
      registries: [
        registry({ url: "https://github.com/acme/plugins", plugins: 7, fetchedAtMs: Date.now() - 12 * 60_000 }),
        registry({ url: "https://plugins.example.com/index.json", error: "HTTP 404", cached: true }),
      ],
    },
  });
});

afterEach(cleanup);

/** Opens it as the page does, in the app's outlet, with its result. */
function show(): { result: Promise<DialogResult<void>> } {
  render(<AppDialogOutlet />);
  let result = Promise.resolve<DialogResult<void>>({ status: "cancelled", reason: "aborted" });
  act(() => {
    result = openDialog(PluginRegistries, undefined);
  });
  return { result };
}

describe("RegistriesDialog", () => {
  it("lists the setting in its order, each as last read, a failure in words, and the add field has the keyboard", () => {
    show();
    const rows = screen.getAllByTestId("registry-status");
    expect(rows.map((r) => within(r).getByTestId("registry-name").textContent)).toEqual(["acme/plugins", "plugins.example.com/index.json"]);
    // When it was read at the right of its name, what it lists on a line of its own: no dot between them.
    const first = within(rows[0] as HTMLElement);
    expect(first.getByTestId("registry-read").textContent).toBe("read 12m ago");
    expect(first.getByTestId("registry-count").textContent).toBe("7 plugins");
    expect(rows.some((r) => r.textContent.includes("·"))).toBe(false);
    // One never read says no time.
    expect(within(rows[1] as HTMLElement).queryByTestId("registry-read")).toBeNull();
    expect(within(rows[1] as HTMLElement).getByRole("alert").textContent).toBe("Not found, or your gh login cannot read it. Showing what it listed last time.");
    expect(document.activeElement).toBe(screen.getByTestId("registry-add"));
    expect(screen.getByText("Saved as you change it")).toBeTruthy();
  });

  it("Enter in the field adds the registry at the end and empties the field", async () => {
    show();
    const field = screen.getByTestId<HTMLInputElement>("registry-add");
    fireEvent.change(field, { target: { value: " octo/more " } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => {
      expect(field.value).toBe("");
    });
    expect(m.save).toHaveBeenCalledWith({ [KEY]: JSON.stringify(["acme/plugins", "https://plugins.example.com/index.json", "octo/more"]) });
  });

  it("one the daemon refuses keeps its text and says why in the error colour", async () => {
    m.save.mockResolvedValue({ ok: false, error: "invalid settings", issues: { [KEY]: "registry \"http://x\": plain http only for localhost; use https" } });
    show();
    const field = screen.getByTestId<HTMLInputElement>("registry-add");
    fireEvent.change(field, { target: { value: "http://x" } });
    fireEvent.keyDown(field, { key: "Enter" });
    const notice = await screen.findByTestId("registry-add-error");
    expect(notice.textContent).toBe("registry \"http://x\": plain http only for localhost; use https");
    expect(notice.className).toContain("text-cf-error-text");
    expect(field.value).toBe("http://x");
  });

  it("one that is there already is not added twice", () => {
    show();
    const field = screen.getByTestId<HTMLInputElement>("registry-add");
    fireEvent.change(field, { target: { value: "https://github.com/acme/plugins.git" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(m.save).not.toHaveBeenCalled();
    expect(field.value).toBe("");
  });

  it("× removes a registry; Close closes", async () => {
    const { result } = show();
    fireEvent.click(screen.getByRole("button", { name: "Remove acme/plugins" }));
    expect(m.save).toHaveBeenCalledWith({ [KEY]: JSON.stringify(["https://plugins.example.com/index.json"]) });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await expect(result).resolves.toEqual({ status: "cancelled", reason: "cancel" });
  });

  it("with none, it says what Browse all lists then", () => {
    setItems([]);
    show();
    expect(screen.getByTestId("plugin-registries-none").textContent).toBe("None yet: Browse all lists the built-in plugins alone.");
  });
});

describe("registryUrl", () => {
  it.each([
    ["acme/plugins", "https://github.com/acme/plugins"],
    ["https://github.com/acme/plugins/", "https://github.com/acme/plugins"],
    ["https://github.com/acme/plugins.git", "https://github.com/acme/plugins"],
    ["https://plugins.example.com/index.json", "https://plugins.example.com/index.json"],
    ["https://plugins.example.com/", "https://plugins.example.com"],
  ])("%s is %s", (item, url) => {
    expect(registryUrl(item)).toBe(url);
  });
});

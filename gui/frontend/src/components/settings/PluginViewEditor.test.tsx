import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginView } from "@/api/plugin";
import type { SettingFieldView } from "@/api/settings";
import { applyPluginEvent, usePluginsStore } from "@/stores/plugins";
import { filesNote } from "./filesNote";
import { PluginViewEditor } from "./PluginViewEditor";

/** Settings › Plugins › Default views: "" is the app's own view, the built-in where the view has one. */
const surface = (plugin: string, id: string, builtInFor = "") => ({
  id, title: id === "detail" ? "Detail" : "Review", icon: "", scope: "pr", when: "", provides: "pr", builtInFor: builtInFor || undefined,
  showCommand: `plugin.${plugin}.show.${id}`, kind: `plugin.${plugin}.${id}`,
});
const plugin = (name: string, o: Partial<PluginView>): PluginView => ({ name, displayName: name === "views" ? "Views" : "Hello", enabled: true, state: "running", needsConsent: false, surfaces: [], ...o }) as PluginView;
const views = plugin("views", { builtIn: true, surfaces: [surface("views", "detail", "pr")] });
const hello = plugin("hello", { surfaces: [surface("hello", "review")] });
const field = { key: "plugins.pull_request_view", title: "Pull request details" } as SettingFieldView;

function show(plugins: PluginView[], value = "") {
  usePluginsStore.setState(applyPluginEvent({ byName: {}, order: [], loaded: false, epoch: 0, dirs: null }, { kind: "snapshot", plugins }));
  render(<PluginViewEditor field={field} value={value} pending={false} invalid={false} commit={vi.fn()} setError={vi.fn()} />);
  fireEvent.click(screen.getByTestId("plugin-view-pr"));
  return screen.getAllByRole("option").map((o) => o.textContent);
}

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
});
afterEach(cleanup);

describe("a view's choices", () => {
  it("are Code Foundry and the plugins while the view has no built-in", () => {
    expect(show([hello])).toEqual(["Code Foundry", "Hello · Review"]);
  });

  it("are Built-in and the replacements once it has one, the built-in not named twice", () => {
    expect(show([views, hello])).toEqual(["Built-in", "Hello · Review"]);
  });

  it("read a choice of the built-in itself as Built-in", () => {
    show([views, hello], "plugin.views.detail");
    expect(screen.getByTestId("plugin-view-pr").textContent).toBe("Built-in");
  });
});

describe("a file view that is for some files", () => {
  const table = { ...surface("csv", "review"), title: "Table", scope: "file", provides: "file", kind: "plugin.csv.table", files: ["*.csv", "*.tsv"] };
  const csv = plugin("csv", { displayName: "CSV Tools", surfaces: [table] });
  const fileField = { key: "plugins.file_view", title: "File viewer" } as SettingFieldView;
  const editor = (value: string) => {
    usePluginsStore.setState(applyPluginEvent({ byName: {}, order: [], loaded: false, epoch: 0, dirs: null }, { kind: "snapshot", plugins: [csv] }));
    render(<PluginViewEditor field={fileField} value={value} pending={false} invalid={false} commit={vi.fn()} setError={vi.fn()} />);
  };

  it("names its files, and once chosen says who draws the others", () => {
    editor("");
    expect(screen.queryByText(/Other files/)).toBeNull();
    fireEvent.click(screen.getByTestId("plugin-view-file"));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Code Foundry", "CSV Tools · Table (*.csv, *.tsv)"]);
    cleanup();
    editor("plugin.csv.table");
    expect(screen.getByTestId("plugin-view-file").textContent).toBe("CSV Tools · Table (*.csv, *.tsv)");
    expect(screen.getByText("Other files: Code Foundry")).toBeTruthy();
  });

  it("shows three globs and how many more", () => {
    expect(filesNote(["*.a", "*.b", "*.c", "*.d", "*.e"])).toBe(" (*.a, *.b, *.c +2)");
    expect(filesNote(undefined)).toBe("");
  });
});

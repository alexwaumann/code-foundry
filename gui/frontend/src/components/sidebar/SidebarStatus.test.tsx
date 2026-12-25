import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));

const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { useCommandsStore } = await import("@/stores/commands");
const { useUiStore } = await import("@/stores/ui");
const { useViewsStore } = await import("@/stores/views");
const { SidebarStatus } = await import("./SidebarStatus");
const { tooltipText } = await import("@/test/tooltip");

/**
 * The sidebar's status row: the palette, Usage, Help and Settings buttons, started like the
 * palette starts their commands, and their pressed state. Settings toggles its sheet (pressed
 * while it or Themes shows), Usage asks the daemon for its tab (pressed while that tab is the
 * selection), Help opens the help overlay, the palette button opens the palette here without a
 * round trip. A click on a button under an open sheet's backdrop is e2e (settings-sheet.spec.ts).
 */

const cmd = (name: string, title: string, keybindings: string[] = []): CommandView => ({ name, title, description: "", category: "View", args: [], keybindings, available: true });

beforeEach(() => {
  resetDaemon();
  useCommandsStore.setState({ commands: [cmd("palette.open", "Command Palette"), cmd("usage.open", "Usage"), cmd("help.open", "Help", ["cmd+/"]), cmd("settings.open", "Settings", ["cmd+,"])] });
  useViewsStore.setState({ settingsOpen: false, themesOpen: false, helpOpen: false });
  useUiStore.setState({ selection: { kind: "thread", id: "a" } });
  act(() => {
    useUiStore.getState().closePalette();
  });
});

afterEach(() => {
  cleanup();
});

function show() {
  render(
    <TooltipProvider>
      <SidebarStatus />
    </TooltipProvider>,
  );
}

const pressed = (id: string) => screen.getByTestId(id).getAttribute("aria-pressed");

describe("SidebarStatus", () => {
  it("Settings toggles its sheet and shows pressed while it is open", () => {
    show();
    expect(pressed("status-settings")).toBe("false");
    fireEvent.click(screen.getByTestId("status-settings"));
    expect(useViewsStore.getState().settingsOpen).toBe(true);
    expect(pressed("status-settings")).toBe("true");
    fireEvent.click(screen.getByTestId("status-settings"));
    expect(useViewsStore.getState().settingsOpen).toBe(false);
    expect(pressed("status-settings")).toBe("false");
  });

  it("Usage runs usage.open through the daemon and shows pressed while its tab is the selection", async () => {
    show();
    expect(pressed("status-usage")).toBe("false");
    fireEvent.click(screen.getByTestId("status-usage"));
    await vi.waitFor(() => {
      expect(invocationsOf("usage.open")).toHaveLength(1);
    });
    act(() => {
      useUiStore.setState({ selection: { kind: "view", name: "usage" } });
    });
    expect(pressed("status-usage")).toBe("true");
    act(() => {
      useUiStore.setState({ selection: { kind: "view", name: "pullrequests" } });
    });
    expect(pressed("status-usage")).toBe("false");
  });

  it("Themes in the Settings sheet presses Settings", () => {
    show();
    act(() => {
      useViewsStore.setState({ themesOpen: true });
    });
    expect(pressed("status-settings")).toBe("true");
  });

  it("Help opens the help overlay; the palette button opens the palette without asking the daemon", async () => {
    show();
    expect(screen.getByTestId("daemon-status")).toBeTruthy();
    fireEvent.click(screen.getByTestId("status-help"));
    expect(useViewsStore.getState().helpOpen).toBe(true);
    fireEvent.click(screen.getByTestId("status-palette"));
    // Deferred a microtask, like cmd+k.
    await vi.waitFor(() => {
      expect(useUiStore.getState().palette.open).toBe(true);
    });
    expect(invocationsOf("palette.open")).toEqual([]);
  });

  it.each([
    ["rebound", ["cmd+alt+s"], "Settings ⌥⌘S"],
    ["unbound", [], "Settings"],
  ])("Settings' tooltip follows its binding: %s", (_case, keybindings, want) => {
    useCommandsStore.setState((s) => ({ commands: s.commands.map((c) => (c.name === "settings.open" ? { ...c, keybindings } : c)) }));
    show();
    expect(tooltipText(screen.getByTestId("status-settings"))).toBe(want);
  });
});

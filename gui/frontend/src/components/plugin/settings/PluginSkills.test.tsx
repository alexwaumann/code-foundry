import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginSkillView } from "@/api/plugin";
import { usePluginRegistryStore } from "@/stores/pluginRegistry";
import { skillsWords } from "./state";

const m = vi.hoisted(() => ({ runCommandForResult: vi.fn() }));
vi.mock("@/stores/commands", async (orig) => ({
  ...(await orig<typeof import("@/stores/commands")>()),
  runCommandForResult: m.runCommandForResult,
}));

const { PluginSkills } = await import("./PluginSkills");

const SKILLS: PluginSkillView[] = [
  { name: "test-watcher", description: "Run the tests, read failures, and wait for a run to finish instead of polling.", enabled: true },
  { name: "test-watcher-setup", description: "Find and set the test command for a project.", enabled: false },
];

const row = (name: string) => {
  const el = document.querySelector<HTMLElement>(`[data-testid="plugin-skill"][data-skill="${name}"]`);
  if (!el) throw new Error(`no skill row ${name}`);
  return within(el);
};
const sw = (name: string) => row(name).getByTestId<HTMLButtonElement>("plugin-skill-switch");

beforeEach(() => {
  m.runCommandForResult.mockReset();
  m.runCommandForResult.mockResolvedValue({ message: "", resultJson: "" });
  usePluginRegistryStore.setState({ failures: {}, busy: {} });
});
afterEach(cleanup);

describe("skillsWords", () => {
  it.each([
    [0, ""],
    [1, "1 skill for agents"],
    [2, "2 skills for agents"],
  ])("%d → %j", (n, want) => {
    expect(skillsWords(n)).toBe(want);
  });
});

describe("PluginSkills", () => {
  it("lists each skill with its slash name, description and switch, then the note", () => {
    render(<PluginSkills plugin="test-watcher" skills={SKILLS} />);
    expect(screen.getByText("Skills for agents")).toBeTruthy();
    expect(row("test-watcher").getByText("/test-watcher")).toBeTruthy();
    expect(row("test-watcher-setup").getByTestId("plugin-skill-description").textContent).toBe("Find and set the test command for a project.");
    expect(sw("test-watcher").getAttribute("aria-checked")).toBe("true");
    expect(sw("test-watcher-setup").getAttribute("aria-checked")).toBe("false");
    expect(sw("test-watcher-setup").getAttribute("aria-label")).toBe("/test-watcher-setup for agents");
    expect(screen.getByText("Every thread can use these. A change applies to running threads at once.")).toBeTruthy();
  });

  it("shows nothing for a plugin without skills", () => {
    const { container } = render(<PluginSkills plugin="hello" skills={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it.each([
    ["test-watcher", { enabled: "false" }, "false"],
    ["test-watcher-setup", {}, "true"],
  ])("flipping %s runs skill.enable %o and shows the choice while it runs", async (skill, enabled, shown) => {
    let done: (v: unknown) => void = () => undefined;
    m.runCommandForResult.mockReturnValue(new Promise((r) => (done = r)));
    render(<PluginSkills plugin="test-watcher" skills={SKILLS} />);
    fireEvent.click(sw(skill));
    expect(m.runCommandForResult).toHaveBeenCalledWith("skill.enable", { skill, plugin: "test-watcher", ...enabled }, expect.objectContaining({ inView: true }));
    expect(sw(skill).getAttribute("aria-checked")).toBe(shown);
    expect(sw(skill).disabled).toBe(true);
    done({ message: "", resultJson: "" });
    await waitFor(() => {
      expect(sw(skill).disabled).toBe(false);
    });
  });

  it("goes back to what is true when the daemon refuses, its words kept under the row", async () => {
    m.runCommandForResult.mockImplementation((_n: string, _a: unknown, o: { onError?: (msg: string) => void }) => {
      o.onError?.("plugin test-watcher has no skill");
      return Promise.resolve(null);
    });
    render(<PluginSkills plugin="test-watcher" skills={SKILLS} />);
    fireEvent.click(sw("test-watcher"));
    await waitFor(() => {
      expect(usePluginRegistryStore.getState().failures["test-watcher"]).toEqual({ action: "skill", message: "plugin test-watcher has no skill" });
    });
    expect(sw("test-watcher").getAttribute("aria-checked")).toBe("true");
    expect(sw("test-watcher").disabled).toBe(false);
  });
});

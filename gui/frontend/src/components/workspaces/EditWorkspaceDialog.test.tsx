import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dismissNotice } from "@/lib/notify";
import { dropToasterTimers } from "@/test/toaster";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));

const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openEditWorkspaceDialog, presentAskedEditWorkspace } = await import("./openEditWorkspace");
const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { addWorkspace, removeProject, removeWorkspace, seedWorld, updateWorkspace } = await import("@/test/projectsWorld");
const { resetLayout } = await import("@/stores/layout");

/**
 * The Edit Workspace dialog (in the app's outlet), as the palette and a caller's workspace.edit with
 * ask open it: it sends the user's edits against the workspace as it stands, in one workspace.edit.
 */

const dialog = () => screen.queryByTestId("edit-workspace-dialog");
const get = (id: string) => within(dialog() as HTMLElement).getByTestId<HTMLInputElement>(id);
const project = (id: string) => within(dialog() as HTMLElement).getByTestId("edit-workspace-projects").querySelector<HTMLElement>(`[data-project="${id}"] button`) as HTMLElement;
const checked = () =>
  [...within(dialog() as HTMLElement).getAllByTestId("edit-workspace-project")].filter((r) => r.querySelector("button")?.getAttribute("aria-checked") === "true").map((r) => r.dataset.project);
const save = () => get("edit-workspace-submit");
const edits = () => invocationsOf("workspace.edit").map((i) => i.args);
const answers = () => invocationsOf("dialog.answered").map((i) => i.args);

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function pickStart(name: string) {
  fireEvent.keyDown(get("edit-workspace-start"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name }));
  await settle();
}

dropToasterTimers();

let shop = "";

beforeEach(() => {
  resetDaemon();
  resetLayout();
  seedWorld();
  // code-foundry and dotfiles, starting in code-foundry.
  shop = addWorkspace("shop", ["repo-cf", "repo-dot"], { primary: "repo-cf" }).id;
  daemon.handlers.set("workspace.edit", () => ({ message: "", resultJson: "" }));
  render(<AppDialogOutlet />);
});

afterEach(() => {
  act(() => {
    dismissNotice();
  });
  cleanup();
});

async function open() {
  act(() => {
    openEditWorkspaceDialog(shop);
  });
  await settle();
}

describe("the Edit Workspace dialog", () => {
  it("shows the workspace as it is, with Save off until something changes", async () => {
    await open();
    expect(get("edit-workspace-name").value).toBe("shop");
    expect(checked()).toEqual(["repo-cf", "repo-dot"]);
    expect(get("edit-workspace-start").textContent).toBe("code-foundry");
    expect(save().disabled).toBe(true);
    fireEvent.change(get("edit-workspace-name"), { target: { value: "store" } });
    expect(save().disabled).toBe(false);
    fireEvent.change(get("edit-workspace-name"), { target: { value: "shop" } });
    expect(save().disabled).toBe(true);
  });

  it("saves the difference in one call, taking a project out without a question", async () => {
    await open();
    fireEvent.change(get("edit-workspace-name"), { target: { value: "store" } });
    fireEvent.click(project("repo-dot"));
    fireEvent.click(project("repo-gp"));
    await pickStart("Workspace folder");
    fireEvent.click(save());
    await settle();
    expect(edits()).toEqual([{ workspace: shop, name: "store", "remove-project": "repo-dot", "add-project": "repo-gp", primary: "workspace" }]);
    expect(dialog()).toBeNull();
  });

  it("unchecking the start shows where the daemon will start threads, and sends no start", async () => {
    await open();
    fireEvent.click(project("repo-cf"));
    await settle();
    // No folder of its own: the first project left, by id.
    expect(get("edit-workspace-start").textContent).toBe("dotfiles");
    fireEvent.click(save());
    await settle();
    expect(edits()).toEqual([{ workspace: shop, "remove-project": "repo-cf" }]);
  });

  it("holds its edits against the workspace as it stands: a change made elsewhere is not sent back", async () => {
    await open();
    fireEvent.click(project("repo-gp"));
    // Elsewhere: renamed, and ghostty-playground added too.
    updateWorkspace(shop, (w) => ({ ...w, name: "market", members: [...w.members, { projectId: "repo-gp", worktreePath: "" }] }));
    await settle();
    expect(get("edit-workspace-name").value).toBe("market");
    expect(save().disabled).toBe(true);
    fireEvent.click(project("repo-sk"));
    fireEvent.click(save());
    await settle();
    expect(edits()).toEqual([{ workspace: shop, "add-project": "repo-sk" }]);
  });

  it("drops a project removed from the app while it is open", async () => {
    await open();
    fireEvent.click(project("repo-sk"));
    removeProject("repo-sk");
    await settle();
    expect(within(dialog() as HTMLElement).queryByTestId("edit-workspace-projects")?.querySelector('[data-project="repo-sk"]')).toBeNull();
    expect(save().disabled).toBe(true);
  });

  it("keeps at least one project", async () => {
    await open();
    fireEvent.click(project("repo-cf"));
    fireEvent.click(project("repo-dot"));
    await settle();
    expect(get("edit-workspace-error").textContent).toBe("A workspace keeps at least one project.");
    expect(save().disabled).toBe(true);
  });

  it("says when the workspace went, keeps the edits on screen, and Save stays off", async () => {
    await open();
    fireEvent.change(get("edit-workspace-name"), { target: { value: "store" } });
    removeWorkspace(shop);
    await settle();
    expect(get("edit-workspace-error").textContent).toBe("This workspace was removed.");
    expect(save().disabled).toBe(true);
    // What the user had on screen stays.
    expect(get("edit-workspace-name").value).toBe("store");
    expect(checked()).toEqual(["repo-cf", "repo-dot"]);
  });

  it("shows the daemon's refusal in place, and an edit takes it away", async () => {
    daemon.handlers.set("workspace.edit", () => {
      throw refuse('already exists: a workspace is called "store"');
    });
    await open();
    fireEvent.change(get("edit-workspace-name"), { target: { value: "store" } });
    fireEvent.click(save());
    await settle();
    expect(dialog()).not.toBeNull();
    expect(get("edit-workspace-error").textContent).toContain("a workspace is called");
    fireEvent.change(get("edit-workspace-name"), { target: { value: "store 2" } });
    expect(within(dialog() as HTMLElement).queryByTestId("edit-workspace-error")).toBeNull();
  });
});

// workspace.edit with ask (presentAskedEditWorkspace): the dialog starts on what the call gave, its
// own Save answers the caller, and closing it is the user's no.
describe("the dialog for a caller's ask", () => {
  const ask = (params: Record<string, string>) => {
    act(() => {
      presentAskedEditWorkspace({ workspace: shop, id: "d1", window: "w1", ...params });
    });
  };

  it("starts on what the call gave, and its Save is the answer", async () => {
    ask({ name: "store", "add-project": "ghostty-playground", primary: "workspace" });
    await settle();
    expect(get("edit-workspace-name").value).toBe("store");
    expect(checked()).toEqual(["repo-cf", "repo-dot", "repo-gp"]);
    expect(get("edit-workspace-start").textContent).toBe("Workspace folder");
    fireEvent.click(save());
    await settle();
    expect(edits()).toEqual([{ workspace: shop, name: "store", "add-project": "repo-gp", primary: "workspace", dialog: "d1", window: "w1" }]);
    expect(answers()).toEqual([]);
  });

  it("Cancel is the user's no", async () => {
    ask({});
    await settle();
    fireEvent.click(get("edit-workspace-cancel"));
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("the workspace removed while it shows: the caller hears that, not a no", async () => {
    ask({});
    await settle();
    removeWorkspace(shop);
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "gone", value: "the workspace was removed while its dialog was open" }]);
  });
});

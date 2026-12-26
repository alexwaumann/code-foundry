import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import { useThreadsStore } from "./threads";

const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const runCommand = vi.hoisted(() => vi.fn());
vi.mock("./commands", () => ({ runCommand }));
const openFileInPanel = vi.hoisted(() => vi.fn());
vi.mock("./filePanel", () => ({ openFileInPanel }));
const { noticePageResult, savedPath } = await import("./pageSaved");

/** file.write's result. */
const written = (path: string) => ({ path, etag: "12.1.a", size: 12, created: true });
/** page.export's result. */
const exported = (path: string) => ({ path, size: 2048, replaced: false, warnings: [] });
const thread = (over: Partial<ThreadView>): ThreadView => ({ id: "t-1", name: "Fix", projectId: "p-1", worktreePath: "/Users/me/wt/fix", workspaceId: "", ...over }) as ThreadView;

interface Shown {
  level: string;
  title: string;
  description: string;
  action: { label: string; onClick: () => void };
  cancel: { label: string; onClick: () => void };
}
const shown = (): Shown => notify.mock.calls[0]?.[0] as Shown;

beforeEach(() => {
  notify.mockReset();
  runCommand.mockReset();
  openFileInPanel.mockReset();
  useThreadsStore.setState({ byId: { "t-1": thread({}) }, order: ["t-1"] });
});

describe("savedPath", () => {
  it.each([
    ["file.write with an absolute path", "file.write", written("/Users/me/wt/fix/rows.csv"), "/Users/me/wt/fix/rows.csv"],
    ["page.export", "page.export", exported("/Users/me/report.html"), "/Users/me/report.html"],
    ["another action", "thread.rename", written("/Users/me/wt/fix/rows.csv"), ""],
    ["no result", "file.write", null, ""],
    ["a result that is no object", "file.write", "saved", ""],
    ["a relative path", "file.write", written("rows.csv"), ""],
    ["no path", "file.write", {}, ""],
  ])("%s", (_name, action, data, want) => {
    expect(savedPath(action, data)).toBe(want);
  });
});

describe("noticePageResult", () => {
  it("names the saved file, opens it in the thread's side panel, and shows it in Finder", () => {
    noticePageResult("t-1", "file.write", written("/Users/me/wt/fix/out/rows.csv"));
    expect(notify).toHaveBeenCalledTimes(1);
    const opts = shown();
    expect(opts.level).toBe("success");
    expect(opts.title).toBe("Saved rows.csv");
    expect(opts.description).toBe("~/wt/fix/out/rows.csv");
    expect(opts.action.label).toBe("Open");
    opts.action.onClick();
    expect(openFileInPanel).toHaveBeenCalledWith("thread:t-1", { project: "p-1", base: "/Users/me/wt/fix", path: "/Users/me/wt/fix/out/rows.csv" });
    expect(opts.cancel.label).toBe("Show in Finder");
    opts.cancel.onClick();
    expect(runCommand).toHaveBeenCalledWith(
      "file.open-in",
      { path: "/Users/me/wt/fix/out/rows.csv", base: "/Users/me/wt/fix", app: "com.apple.finder" },
      expect.objectContaining({ activeProjectId: "p-1", activeWorktreePath: "/Users/me/wt/fix" }),
    );
  });

  it("says where page.export wrote the page, as a write does", () => {
    noticePageResult("t-1", "page.export", exported("/Users/me/wt/fix/report.html"));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(shown().title).toBe("Saved report.html");
    expect(shown().description).toBe("~/wt/fix/report.html");
  });

  it("reveals in the file's folder when the thread is not loaded", () => {
    useThreadsStore.setState({ byId: {}, order: [] });
    noticePageResult("t-1", "file.write", written("/Users/me/rows.csv"));
    shown().cancel.onClick();
    expect(runCommand).toHaveBeenCalledWith("file.open-in", { path: "/Users/me/rows.csv", base: "/Users/me", app: "com.apple.finder" }, expect.anything());
  });

  it("shows nothing for an action that wrote no file", () => {
    noticePageResult("t-1", "thread.rename", null);
    noticePageResult("t-1", "file.write", null);
    expect(notify).not.toHaveBeenCalled();
  });
});

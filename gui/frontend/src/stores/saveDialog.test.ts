// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { answerSaveDialog } from "./saveDialog";

// The window's own events stream, the host (null: a browser) and the commands it runs.
const fake = vi.hoisted(() => ({
  clientId: "w1",
  host: { version: "test" } as { version: string } | null,
  saveFile: vi.fn<(folder: string, name: string) => Promise<string | null>>(),
  runs: [] as { name: string; args: Record<string, string>; toasts: boolean }[],
}));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => fake.clientId }));
vi.mock("@/api/app", async (orig) => ({ ...(await orig<typeof import("@/api/app")>()), appInfo: () => Promise.resolve(fake.host), saveFile: fake.saveFile }));
vi.mock("@/stores/commands", () => ({
  // toasts: whether a failure, an answer that came too late, is toasted.
  runCommandForResult: (name: string, args: Record<string, string>, opts: { expected?: (err: unknown) => boolean } = {}) => {
    fake.runs.push({ name, args, toasts: !opts.expected?.(new Error("late")) });
    return Promise.resolve({ message: "", resultJson: "{}" });
  },
}));

const ask = { id: "d1", window: "w1", folder: "/Users/u/notes", name: "report.md" };

beforeEach(() => {
  fake.clientId = "w1";
  fake.host = { version: "test" };
  fake.saveFile.mockReset();
  fake.runs.length = 0;
});

it("shows the dialog only in the window that was asked, where the user is", async () => {
  fake.saveFile.mockResolvedValue("/Users/u/notes/picked.md");
  await answerSaveDialog({ ...ask, window: "w2" });
  await answerSaveDialog({ ...ask, id: "" });
  expect(fake.saveFile).not.toHaveBeenCalled();
  expect(fake.runs).toEqual([]);
  await answerSaveDialog(ask);
  expect(fake.saveFile).toHaveBeenCalledWith("/Users/u/notes", "report.md");
  expect(fake.runs).toEqual([{ name: "file.picked", args: { dialog: "d1", window: "w1", answer: "picked", path: "/Users/u/notes/picked.md" }, toasts: true }]);
});

it("answers cancelled, failed, and in a browser that it has no such dialog", async () => {
  fake.saveFile.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("no panel"));
  await answerSaveDialog(ask);
  await answerSaveDialog(ask);
  fake.host = null;
  await answerSaveDialog(ask);
  expect(fake.saveFile).toHaveBeenCalledTimes(2);
  expect(fake.runs.map((r) => r.args.answer)).toEqual(["cancelled", "failed", "no-dialog"]);
  // Too late, nothing was lost.
  expect(fake.runs.map((r) => r.toasts)).toEqual([false, false, false]);
});

import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { DiffFile } from "../Diff";
import { DiffModels, FOLDED_OVER } from "./diffModels";
import { noteOf, wordsOf } from "./fileRow";

const file = (path: string, base: string | null, head: string | null, more: Partial<DiffFile> = {}): DiffFile => ({ path, status: "modified", base, head, ...more });
const entry = (models: DiffModels, id: string) => models.get().find((one) => one.id === id);
const drawn = (models: DiffModels, id: string) => entry(models, id)?.drawn;
/**
 * No time passes: update reads every file at once however slow the machine, where it reads for
 * 50 ms of it, and a loaded one can take that for the first file alone. The time running out is
 * "shows a file's last diff…".
 */
const stillClock = () => {
  vi.spyOn(performance, "now").mockReturnValue(0);
  onTestFinished(() => { vi.restoreAllMocks(); });
};

describe("DiffModels", () => {
  it("draws small files at once, and says what there is when no line differs", () => {
    stillClock();
    const models = new DiffModels();
    models.update([
      file("a.txt", "one\ntwo\n", "one\n2\n"), file("new.txt", null, "", { status: "added" }), file("gone.txt", "", null, { status: "deleted" }),
      file("b.txt", "x\n", "x\n", { status: "renamed", oldPath: "old.txt" }), file("c.txt", "x\n", "x\n"), file("pic.png", null, null, { binary: true }),
      { path: "p.txt", patch: "--- a/p.txt\n+++ b/p.txt\n@@ -1 +1 @@\n-x\n+y\n" }, { path: "q.txt", patch: "not a patch" }, { path: "later.txt" },
    ]);
    expect(models.get().map(({ id, drawn }) => [id, drawn?.added, drawn?.deleted, drawn?.note])).toEqual([
      ["a.txt", 1, 1, null], ["new.txt", 0, 0, "Empty file"], ["gone.txt", 0, 0, "Was empty"], ["b.txt", 0, 0, "Contents unchanged"],
      ["c.txt", 0, 0, "No changes in the contents"], ["pic.png", undefined, undefined, undefined], ["p.txt", 1, 1, null],
      ["q.txt", 0, 0, "Nothing here reads as a diff"], ["later.txt", undefined, undefined, undefined],
    ]);
  });

  it("says of each file that its mode changed, once", () => {
    stillClock();
    const mode = { baseMode: "100644", headMode: "100755" };
    const patch = "diff --git a/p.txt b/p.txt\nold mode 100644\nnew mode 100755\n";
    const models = new DiffModels();
    models.update([
      file("alone.txt", "x\n", "x\n", mode), file("edited.txt", "x\n", "y\n", mode), file("moved.txt", "x\n", "x\n", { status: "renamed", oldPath: "old.txt", ...mode }),
      file("tool", null, null, { binary: true, ...mode }), { path: "p.txt", patch }, { path: "q.txt", patch: `${patch}--- a/p.txt\n+++ b/p.txt\n@@ -1 +1 @@\n-x\n+y\n` }, file("same.txt", "x\n", "y\n"),
    ]);
    expect(models.get().map((one) => [one.id, wordsOf(one), noteOf(one)])).toEqual([
      ["alone.txt", "", "Mode 100644 → 100755"], ["edited.txt", "mode 100644 → 100755", null], ["moved.txt", "renamed, mode 100644 → 100755", "Contents unchanged"],
      ["tool", "mode 100644 → 100755", "Binary file"], ["p.txt", "", "Mode 100644 → 100755"], ["q.txt", "mode 100644 → 100755", null], ["same.txt", "", null],
    ]);
    // Back to the mode it had: the contents are the same ones, what is said of them is not.
    models.update([file("alone.txt", "x\n", "x\n")]);
    expect(models.get().map(noteOf)).toEqual(["No changes in the contents"]);
  });

  it("keeps the entry of a file that is the same, and its diff when only the file's other fields are others", () => {
    stillClock();
    const models = new DiffModels();
    const same = file("a.txt", "1\n", "2\n");
    models.update([same, file("b.txt", "1\n", "2\n")]);
    const before = models.get();
    models.update([same, file("b.txt", "1\n", "2\n", { load: () => undefined })]);
    expect(models.get()[0]).toBe(before[0]);
    expect(models.get()[1]?.file.load).toBeDefined();
    expect(models.get()[1]?.drawn).toBe(before[1]?.drawn);
    models.update([...models.get()].map(({ file }) => file));
    expect(models.get()[1]?.drawn).toBe(before[1]?.drawn);
  });

  it("shows a file's last diff until the next one is read, and reads only the latest", async () => {
    const models = new DiffModels();
    models.update([file("a.txt", "1\n", "2\n")]);
    const before = drawn(models, "a.txt");
    const long = (end: string) => Array.from({ length: 4000 }, (_, i) => `line ${String(i * 7 % 13)} ${String(i)}${end}`).join("\n");
    // No time is left to read anything at once.
    vi.spyOn(performance, "now").mockImplementation((() => { let now = 0; return () => (now += 60); })());
    models.update([file("a.txt", long(""), long("x"))]);
    expect(entry(models, "a.txt")).toMatchObject({ drawn: before, current: false });
    const reading = models.read();
    models.update([file("a.txt", long(""), long("y"))]);
    vi.restoreAllMocks();
    const told = vi.fn();
    models.subscribe(told);
    await reading;
    expect(entry(models, "a.txt")?.current).toBe(true);
    expect(drawn(models, "a.txt")?.diff.additionLines[0]).toBe("line 0 0y\n");
    expect(told).toHaveBeenCalledOnce();
  });

  it("gives two parts of a patch for one path an entry each", () => {
    const models = new DiffModels();
    models.update([file("a.txt", "1\n", "2\n"), file("a.txt", "2\n", "3\n")]);
    expect(new Set(models.get().map(({ id }) => id)).size).toBe(2);
  });

  it("knows a long file before and after it is read, and never takes that back", () => {
    stillClock();
    const models = new DiffModels();
    const many = "x\n".repeat(FOLDED_OVER + 10);
    models.update([{ path: "a.txt", added: 4000, deleted: 0 }, file("b.txt", null, many), file("c.txt", null, "x\n")]);
    expect(models.get().map(({ long }) => long)).toEqual([true, true, false]);
    models.update([{ path: "a.txt", added: 1, deleted: 0 }, file("b.txt", null, "x\n"), file("c.txt", null, many)]);
    expect(models.get().map(({ long }) => long)).toEqual([true, true, false]);
  });
});

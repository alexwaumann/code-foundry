import { describe, expect, it } from "vitest";
import type { DiffFile } from "../Diff";
import { DiffFind } from "./diffFind";
import { DiffModels } from "./diffModels";

const base = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`).join("\n") + "\n";
const files: DiffFile[] = [
  { path: "a.txt", status: "modified", base, head: base.replace("line 10\n", "ten\n") },
  { path: "new.png", oldPath: "old.png", status: "renamed", binary: true },
  { path: "later.txt", status: "modified", load: () => {} },
  { path: "p.txt", status: "modified", patch: "--- a/p.txt\n+++ b/p.txt\n@@ -9,2 +9,2 @@\n line 9\n-line 10\n+ten\n" },
];
/** Every file read: `update` reads at once only what fits in its time, which a loaded machine may not give it. */
async function entries() {
  const models = new DiffModels();
  models.update(files);
  await models.read();
  return models.get();
}

describe("what Diff gives the app's find", () => {
  it("is each file's row and all its lines, those left out too, in one column's order", async () => {
    const find = new DiffFind();
    const texts = find.texts(await entries(), true, () => false);
    expect(texts.slice(0, 13)).toEqual(["a.txt", ...Array.from({ length: 10 }, (_, i) => `line ${String(i + 1)}`), "ten", "line 11"]);
    expect(texts.slice(32)).toEqual(["old.png → new.png", "later.txt", "p.txt", "line 9", "line 10", "ten"]);
    expect([0, 10, 11, 31, 36, 37].map((i) => find.at(i))).toEqual([
      { id: "a.txt", side: "head", line: 0 }, { id: "a.txt", side: "base", line: 10 }, { id: "a.txt", side: "head", line: 10 },
      { id: "a.txt", side: "head", line: 30 }, { id: "p.txt", side: "base", line: 10 }, { id: "p.txt", side: "head", line: 10 },
    ]);
  });

  it("has no rows of files that are not drawn, nor lines of one that stays folded", async () => {
    const find = new DiffFind();
    expect(find.texts(await entries(), false, ({ id }) => id === "a.txt")).toEqual(["line 9", "line 10", "ten"]);
    expect(find.at(0)).toEqual({ id: "p.txt", side: "head", line: 9 });
  });

  it("finds a row's element on its side, only while its file is drawn", async () => {
    const find = new DiffFind();
    const texts = find.texts(await entries(), true, () => false);
    const box = document.createElement("div");
    box.innerHTML = "<b data-diff-file></b>";
    box.attachShadow({ mode: "open" }).innerHTML = '<div data-content><p data-line="10" data-line-type="change-deletion">line 10</p><p data-line="10" data-line-type="change-addition">ten</p></div>';
    const boxOf = (id: string) => (id === "a.txt" ? box : undefined);
    expect(find.element(0, boxOf)).toBeNull();
    document.body.append(box);
    expect(find.element(0, boxOf)?.localName).toBe("b");
    expect(find.element(texts.indexOf("line 10"), boxOf)?.textContent).toBe("line 10");
    expect(find.element(texts.indexOf("ten"), boxOf)?.textContent).toBe("ten");
    expect(find.element(texts.indexOf("line 20"), boxOf)).toBeNull();
    expect(find.element(texts.lastIndexOf("ten"), boxOf)).toBeNull();
    box.remove();
  });
});

import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { EmberTaskState, type EmberService } from "../src/gen/codefoundry/v1/ember_pb";
import { CompareWorktreeResponseSchema, GetWorktreeCompareFileResponseSchema, type CompareWorktreeResponse, type GetWorktreeCompareFileResponse } from "../src/gen/codefoundry/v1/project_pb";
import { ThreadReportStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { AreaService } from "./areas/area";
import { fixturePng } from "./files";
import type { World } from "./world";

interface SavedVersion {
  summary: { taskId: string; version: number; updatedAtMs: number; title: string; outcome: string; branch: string; warning: string };
  comparison: CompareWorktreeResponse;
  files: Map<string, GetWorktreeCompareFileResponse>;
}

const image = (name: string) => /\.(png|jpe?g|gif|webp|avif)$/i.test(name);

export class MockEmberVersions {
  private readonly history = new Map<string, SavedVersion[]>();

  constructor(private readonly world: World) {}

  reset() {
    this.history.clear();
  }

  capture(id: string, completed: boolean) {
    const task = this.world.ember.task(id);
    if (!task) return;
    const w = this.world.threads.get(task.threadId);
    const disk = this.world.files;
    const history = this.history.get(id) ?? [];
    // The original review e2e takes its second screenshot after completion.
    // Keep that fixture legacy until the caller supplies a comparison first.
    if (id === "t-1a2b3c4d" && !history.length && w && !disk?.comparisonFixtures.has(w.worktreePath)) return;
    const report = task.thread?.report;
    const summary = {
      taskId: id, version: (history[0]?.summary.version ?? 0) + 1, updatedAtMs: task.updatedAt.getTime(),
      title: task.title, outcome: task.outcome || (report?.status === ThreadReportStatus.DONE ? report.summary : ""),
      branch: task.branch || w?.branch || "", warning: "",
    };
    const saved: SavedVersion = { summary, comparison: create(CompareWorktreeResponseSchema), files: new Map() };
    this.history.set(id, [saved, ...history.slice(0, 19)]);
    const unavailable = (error: string) => {
      summary.warning = (summary.warning + " " + error).trim();
      saved.comparison = create(CompareWorktreeResponseSchema, { error });
      saved.files.clear();
    };
    if (!completed) {
      unavailable("Task details changed without a new completion. No files were captured.");
      return;
    }
    if (!w) {
      unavailable("No worker was available at completion.");
      return;
    }
    const { projectId, worktreePath } = w;
    const tree = this.world.projects.get(projectId)?.worktrees.find((t) => t.path === worktreePath);
    if (Object.entries(w.checkoutPaths).some(([p, path]) => p !== projectId && path)) summary.warning = "Only the worker’s primary checkout was captured.";
    if (!disk || !tree) {
      unavailable("The worker’s Git checkout was unavailable at completion.");
      return;
    }
    if (summary.branch && tree.branch !== summary.branch) {
      unavailable("The worker’s checkout was no longer on the recorded branch.");
      return;
    }
    summary.branch = tree.branch;
    try {
      saved.comparison = create(CompareWorktreeResponseSchema, disk.compare(projectId, worktreePath, undefined, undefined));
    } catch {
      unavailable("The worker’s changes could not be compared at completion.");
      return;
    }
    const list = saved.comparison;
    if (list.head) list.head.label = "Saved working tree";
    if (list.files.length > 10000) {
      list.files.length = 10000;
      list.truncated = true;
      summary.warning += " The comparison omitted some file names.";
    }
    let budget = 8 << 20;
    let remaining = 128;
    let partial = 0;
    for (const f of [...list.files].sort((a, b) => Number(image(b.path)) - Number(image(a.path)))) {
      if (remaining <= 0 || !budget || (f.binary && !image(f.path))) {
        partial++;
        continue;
      }
      remaining--;
      try {
        const d = create(GetWorktreeCompareFileResponseSchema, disk.compareFile(projectId, worktreePath, undefined, undefined, f.path, f.oldPath));
        if (d.error || (!d.old?.present && !d.new?.present)) {
          partial++;
          continue;
        }
        let size = 0;
        for (const side of [d.old, d.new]) {
          if (!side) continue;
          side.truncated ||= side.contents.length > (1 << 20) || (side.binary && !image(f.path));
          side.contents = side.binary && side.truncated ? new Uint8Array() : Uint8Array.from(side.contents.subarray(0, 1 << 20));
          size += side.contents.length;
        }
        if (size > budget || d.old?.truncated || d.new?.truncated) partial++;
        if (size > budget) continue;
        budget -= size;
        saved.files.set(f.path, d);
      } catch {
        partial++;
      }
    }
    if (partial) summary.warning += ` Files with incomplete or unavailable contents: ${String(partial)}.`;
    summary.warning = summary.warning.trim();
  }

  list(id: string) {
    if (!id) throw new ConnectError("task_id is required", Code.InvalidArgument);
    if (!this.world.ember.task(id)) throw new ConnectError("no such task", Code.NotFound);
    return (this.history.get(id) ?? []).map((v) => v.summary);
  }

  get(id: string, version: number) {
    if (!id || !version) throw new ConnectError("task_id and version are required", Code.InvalidArgument);
    const saved = this.history.get(id)?.find((v) => v.summary.version === version);
    if (!saved) throw new ConnectError("no saved comparison for this version", Code.NotFound);
    return saved;
  }

  /** Seed the same disk and take the same completion path as manual fixtures. */
  seed() {
    const id = "t-1a2b3c4d";
    const root = this.world.threads.get("s-ember-notes")?.worktreePath;
    const disk = this.world.files;
    if (!root || !disk || this.history.has(id)) return;
    const text = new TextEncoder();
    const base = text.encode("# Release notes\n\nDraft\n");
    const first = "# Release notes for 0.20\n\n- Review worker changes\n- Find earlier requests\n";
    const second = "# Release notes for 0.20\n\n## Ember\n\n- Review worker changes (#241)\n- Find earlier requests (#248)\n";
    const before = previewImage(0);
    for (const [index, notes] of [first, second].entries()) {
      if (index) this.world.ember.updateTask(id, { state: EmberTaskState.DOING, outcome: "" });
      disk.seedComparison(root + "/docs/release-notes/0.20.md", base, text.encode(notes));
      disk.seedComparison(root + "/docs/release-notes/preview.png", before, previewImage(index + 1));
      this.world.ember.updateTask(id, { state: EmberTaskState.DONE, outcome: index ? "Grouped the notes by feature and added links to the pull requests." : "Drafted the release notes for 0.20." });
    }
  }
}

// The release notes thumbnail, then links, then the revision after feedback.
export function previewImage(revision: number) {
  return fixturePng(480, 264, (row, y) => {
    const rect = (x: number, top: number, width: number, height: number, rgb: number[]) => {
      if (y >= top && y < top + height) row.fill(Buffer.from(rgb), x * 3, (x + width) * 3);
    };
    row.fill(249);
    rect(32, 32, revision ? 232 : 136, 18, [35, 41, 56]);
    rect(32, 68, 416, 2, [220, 222, 228]);
    if (revision >= 2) rect(32, 92, 78, 12, [111, 71, 185]);
    for (let i = 0; i < (revision ? 3 : 1); i++) {
      const top = (revision >= 2 ? 132 : 96) + 36 * i;
      rect(32, top, 9, 9, [111, 71, 185]);
      rect(56, top, [210, 260, 166][i] ?? 0, 9, [112, 120, 138]);
      if (revision >= 2) rect(revision === 3 ? 378 : 353, top - 4, 70, 17, [178, 195, 251]);
    }
  });
}

export const emberService: AreaService<typeof EmberService> = ({ emberVersions: history }) => ({
  listVersions: ({ taskId }) => ({ versions: history.list(taskId).map((v) => ({ ...v, updatedAtMs: BigInt(v.updatedAtMs) })) }),
  getVersion: ({ taskId, version }) => ({ comparison: history.get(taskId, version).comparison }),
  getVersionFile: ({ taskId, version, path }) => {
    if (!path) throw new ConnectError("path is required", Code.InvalidArgument);
    const sides = history.get(taskId, version).files.get(path);
    if (!sides) throw new ConnectError("this file was not saved with the version", Code.NotFound);
    return { sides };
  },
});

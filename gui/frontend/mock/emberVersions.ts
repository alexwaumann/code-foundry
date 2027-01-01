import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { EmberTaskState, type EmberService } from "../src/gen/codefoundry/v1/ember_pb";
import { CompareWorktreeResponseSchema, GetWorktreeCompareFileResponseSchema, type CompareWorktreeResponse, type GetWorktreeCompareFileResponse } from "../src/gen/codefoundry/v1/project_pb";
import { ThreadReportStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { AreaService } from "./areas/area";
import { imageSize } from "./imageSize";
import { previewImage } from "./png";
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

  /**
   * The picture of a task's current result (internal/store/ember/picture.go): its latest saved
   * version's, when that version is of this result, with the size from the file's header. The
   * file is the one the window's card shows (ember/lib/emberReview.ts savedImage).
   */
  picture(id: string, updatedAt: Date): { version: number; path: string; width: number; height: number } | undefined {
    const latest = this.history.get(id)?.[0];
    if (!latest || latest.summary.updatedAtMs !== updatedAt.getTime() || latest.comparison.error) return undefined;
    const files = [...latest.comparison.files].sort((a, b) => Number(b.status === "U") - Number(a.status === "U"));
    const file = files.find((f) => !f.submodule && image(f.path) && f.status !== "D" && !/before\.[^.]+$/.test(f.path));
    const side = file && latest.files.get(file.path)?.new;
    if (!file || !side?.present || side.truncated || !side.contents.length) return undefined;
    const size = imageSize(side.contents);
    return size ? { version: latest.summary.version, path: file.path, ...size } : undefined;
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
    // Ember's reply on the finished notes delivers their card (ember/lib/emberConversation).
    this.world.deliverEmberTask(id, "The release notes are up, grouped by feature with a link to each pull request.");
  }
}

export const emberService: AreaService<typeof EmberService> = ({ emberVersions: history }) => ({
  getVersionFile: ({ taskId, version, path }) => {
    if (!path) throw new ConnectError("path is required", Code.InvalidArgument);
    const sides = history.get(taskId, version).files.get(path);
    if (!sides) throw new ConnectError("this file was not saved with the version", Code.NotFound);
    return { sides };
  },
});

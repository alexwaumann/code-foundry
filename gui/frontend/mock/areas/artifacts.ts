/**
 * The artifacts' commands (internal/command commands_artifact*.go): what a thread attaches, its
 * card, the list, the tab of one, and who links it. The records are mock/artifacts.ts.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { ArtifactKind } from "../../src/gen/codefoundry/v1/thread_pb";
import type { artifactReads } from "../artifactReads";
import { artifactRecord, kindOf, titleOf, type MockArtifact } from "../artifacts";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { MockFiles } from "../files";
import { askingThread, blankArg, callerIsUser, givenArg } from "../invoke";
import { nextCheckLine, pageWarnings, WARN_NOT_LINKED, WARN_SHOWN_BEFORE } from "../pageChecks";
import { readFor } from "../readRegistry";
import { table } from "../tabwriter";
import type { World } from "../world";
import type { AreaCommands } from "./area";
import { artifactImages, openItemTab, plainNote } from "./layout";

type Ctx = UiContext | undefined;
type Args = Record<string, string>;

/** pageReadMax: how much of a page pageWarnings reads. */
const PAGE_READ_MAX = 256n << 10n;

/** ArtifactKind as a card has it. */
const CARD_KIND: Record<MockArtifact["kind"], ArtifactKind> = { page: ArtifactKind.PAGE, document: ArtifactKind.DOCUMENT, images: ArtifactKind.IMAGES };

function warningsOf(files: MockFiles | null, path: string): string[] {
  // Nothing when the page cannot be read.
  try {
    const r = files?.readFile("", path, PAGE_READ_MAX);
    return !r || r.notFound || r.isDir ? [] : pageWarnings(new TextDecoder().decode(r.contents));
  } catch {
    return [];
  }
}

function attach(world: World, a: Args) {
  const id = a.thread ?? "";
  if (!id) throw new CommandError("invalid", "needs a thread to attach it to (--thread, or run it inside a thread)");
  const t = world.thread(id), name = t.name || id, files = (a.path ?? "").split("\n"), first = files[0] ?? "", again = a.again === "true";
  const kind = kindOf(files);
  if (kind === "page") world.pages.refuseSelfContained(t.worktreePath, first);
  const { artifact, linked } = world.artifacts.attach(id, "attach", { id: a.artifact ?? "", files, title: a.title ?? "", description: a.description ?? "", icon: a.icon ?? "" });
  const card = world.logs.attachCard(id, { ...artifact, kind: CARD_KIND[kind] }, first, again, a.icon ?? "");
  // The thread owns the page now: a new owner is announced, as the daemon's Record does.
  if (kind === "page") world.pages.shown(first, id);
  let message = `attached ${files.join(", ")} to thread ${name}: artifact ${artifact.id}`;
  if (card.reused) {
    message = `updated the card that thread ${name} has of artifact ${artifact.id} (${files.join(", ")}): it opens the artifact as it is now, so an edit needs no other card`;
  }
  const warnings = kind === "page" ? warningsOf(world.files, first) : [];
  if (kind === "page") message += `\n${nextCheckLine(first, warnings.length)}`;
  // What follows is about the card, and no check of the file.
  if (card.earlier && !again) warnings.push(WARN_SHOWN_BEFORE.replace("%s", card.earlier));
  if (!linked) warnings.push(WARN_NOT_LINKED);
  const json = { threadId: id, artifact: artifactRecord(artifact), itemId: card.item.id ?? "", ...(card.reused ? { reused: true } : {}), warnings };
  return Promise.resolve({ message, resultJson: JSON.stringify(json), warnings });
}

async function list(world: World, ctx: Ctx, a: Args) {
  const own = askingThread(ctx);
  const args = { ...a, ...(a.limit ? { limit: Number(a.limit) } : {}), ...(own && !a.artifact && !a.thread && !a.project && !blankArg(ctx, "thread") ? { thread: own } : {}) };
  const page = (await readFor(world, "artifact.list", args)) as ReturnType<(typeof artifactReads)["artifact.list"]>;
  const rows = page.items.map((r) => [
    r.id, r.kind, r.title, (r.files[0] ?? "") + (r.files.length > 1 ? ` and ${String(r.files.length - 1)} more` : ""), r.threads.map((t) => t.threadId).join(" "),
  ]);
  const message = rows.length === 0 ? "no artifacts" : table(rows) + (page.next ? `\nmore: --after ${page.next}` : "");
  return { message, resultJson: JSON.stringify(page) };
}

function open(world: World, ctx: Ctx, a: Args) {
  const rec = world.artifacts.get(a.artifact ?? "");
  const t = ctx?.activeThreadId ? world.thread(ctx.activeThreadId) : undefined;
  const file = rec.files[0] ?? "", base = t?.worktreePath || file.slice(0, file.lastIndexOf("/"));
  const params: Record<string, string> = { project: t?.projectId ?? "", base };
  let kind = "file";
  if (rec.kind === "images") {
    kind = "gallery";
    Object.assign(params, { artifact: rec.id, title: cutTitle(plainNote(titleOf(rec)), 80), images: artifactImages(world, base, rec) });
  } else {
    if (world.files?.kindAt(file) !== "file") throw new ConnectError(`artifact ${rec.id} has no file any more: ${file} is gone`, Code.NotFound);
    params.path = file;
    if (rec.kind === "page") Object.assign(params, { page: "1", title: cutTitle(plainNote(titleOf(rec)), 100) });
  }
  const { message, existing, focused } = openItemTab(world, ctx, a, t?.id ?? "", kind, params);
  if (t) {
    world.artifacts.link(rec.id, t.id, callerIsUser(ctx) ? "user" : "open", true);
    if (rec.kind === "page") world.pages.shown(file, t.id);
  }
  return Promise.resolve({ message, resultJson: JSON.stringify({ existing, focused }) });
}

/** cutTitle: at most most characters of it. */
function cutTitle(title: string, most: number): string {
  const chars = Array.from(title);
  return chars.length <= most ? title : `${chars.slice(0, most - 1).join("")}…`;
}

function edit(world: World, ctx: Ctx, a: Args) {
  const said = (name: string) => (givenArg(ctx, name) || blankArg(ctx, name) ? (a[name] ?? "") : undefined);
  const texts = { title: said("title"), description: said("description"), icon: said("icon") };
  if (Object.values(texts).every((v) => v === undefined)) throw new CommandError("invalid", "nothing to change: give a title, a description or an icon");
  const rec = world.artifacts.describe(a.artifact ?? "", texts);
  return Promise.resolve({ message: `changed artifact ${rec.id}: ${titleOf(rec)}`, resultJson: JSON.stringify(artifactRecord(rec)) });
}

function link(world: World, a: Args) {
  if (!a.thread) throw new CommandError("invalid", "needs a thread (--thread, or run it inside a thread)");
  const t = world.thread(a.thread), linked = a.linked !== "false", name = t.name || t.id;
  const { artifact, changed } = world.artifacts.link(a.artifact ?? "", t.id, "manual", linked);
  const message = linked
    ? changed ? `linked artifact ${artifact.id} to thread ${name}` : `artifact ${artifact.id} is linked to thread ${name} already`
    : changed ? `took artifact ${artifact.id} off thread ${name}` : `artifact ${artifact.id} is not linked to thread ${name}`;
  return Promise.resolve({ message, resultJson: JSON.stringify({ threadId: t.id, changed, artifact: artifactRecord(artifact) }) });
}

export const commands: AreaCommands = (world): CommandEntry[] => {
  world.ids.listers.artifact ??= () => world.artifacts.ids();
  // The CLI outside a thread too, so it reaches "needs a thread" (and works there with --thread).
  const hasThreadOrCLI = (c: Ctx) => !c?.activeView || Boolean(c.activeThreadId);
  return [
    verb("artifact.attach", { when: hasThreadOrCLI, run: (_ctx, a) => attach(world, a) }),
    verb("artifact.list", { run: (ctx, a) => list(world, ctx, a) }),
    verb("artifact.open", { run: (ctx, a) => open(world, ctx, a) }),
    verb("artifact.edit", { run: (ctx, a) => edit(world, ctx, a) }),
    verb("thread.artifact.link", { when: hasThreadOrCLI, run: (_ctx, a) => link(world, a) }),
    verb("view.visual", {
      when: hasThreadOrCLI,
      run: (_ctx, a) => {
        const thread = a.thread ?? "";
        if (!thread || !a.html?.trim()) throw new CommandError("invalid", "needs a thread and HTML");
        world.thread(thread);
        const item = world.logs.showVisual(thread, a.html, a.title ?? "").id ?? "";
        return Promise.resolve({ message: `shown visual ${item} in thread ${thread}`, resultJson: JSON.stringify({ threadId: thread, itemId: item }) });
      },
    }),
  ];
};

/**
 * The artifacts' commands (internal/command commands_artifact*.go): what a thread attaches, its
 * card, the list, the tab of one, and who links it. The records are mock/artifacts.ts.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { ArtifactKind } from "../../src/gen/codefoundry/v1/thread_pb";
import type { artifactReads } from "../artifactReads";
import { artifactRecord, kindOf, titleOf, type MockArtifact, type Restored } from "../artifacts";
import { artifactsKeptFor } from "../artifactsKept";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import { tildePath } from "../requests";
import type { MockFiles } from "../files";
import { askerOf } from "../emberChatKept";
import { askingThread, blankArg, byteSize, callerIsUser, confirmedIn, givenArg } from "../invoke";
import { nextCheckLine, pageWarnings, WARN_NOT_LINKED, WARN_SHOWN_BEFORE } from "../pageChecks";
import { readFor } from "../readRegistry";
import { table } from "../tabwriter";
import type { World } from "../world";
import type { AreaCommands } from "./area";
import { artifactImages, openItemTab, plainNote } from "./layout";
import { navigated } from "../navigated";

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

/** shownTo: the record as the caller of ctx sees it. */
const shownTo = (world: World, ctx: Ctx, rec: MockArtifact) => artifactRecord(artifactsKeptFor(world, ctx)?.shown(rec) ?? rec);

/** checked: the artifact of the id, refused as none to a caller that may not know of it. */
function checked(world: World, ctx: Ctx, id: string): MockArtifact {
  artifactsKeptFor(world, ctx)?.check(id);
  return world.artifacts.get(id);
}

function attach(world: World, ctx: Ctx, a: Args) {
  const id = a.thread ?? "";
  if (!id) throw new CommandError("invalid", "needs a thread to attach it to (--thread, or run it inside a thread)");
  const t = world.thread(id), name = t.name || id, files = (a.path ?? "").split("\n"), first = files[0] ?? "", again = a.again === "true";
  const kept = artifactsKeptFor(world, ctx);
  kept?.checkFiles(files);
  if (a.artifact) kept?.check(a.artifact);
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
  const json = { threadId: id, artifact: shownTo(world, ctx, artifact), itemId: card.item.id ?? "", ...(card.reused ? { reused: true } : {}), warnings };
  return Promise.resolve({ message, resultJson: JSON.stringify(json), warnings });
}

async function list(world: World, ctx: Ctx, a: Args) {
  const own = askingThread(ctx);
  const args = {
    ...a, ...(a.limit ? { limit: Number(a.limit) } : {}), ...(a.saved !== undefined ? { saved: a.saved === "true" } : {}),
    ...(own && !a.artifact && !a.thread && !a.project && a.saved === undefined && !blankArg(ctx, "thread") ? { thread: own } : {}),
  };
  const page = (await readFor(world, "artifact.list", args, "", askerOf(ctx))) as ReturnType<(typeof artifactReads)["artifact.list"]>;
  const rows = page.items.map((r) => [
    r.id, r.kind + (r.saved ? ", saved" : ""), r.title, (r.files[0] ?? "") + (r.files.length > 1 ? ` and ${String(r.files.length - 1)} more` : ""), r.threads.map((t) => t.threadId).join(" "),
  ]);
  let message = rows.length === 0 ? "no artifacts" : table(rows) + (page.next ? `\nmore: --after ${page.next}` : "");
  const one = page.items.length === 1 && a.artifact ? world.artifacts.get(page.items[0]?.id ?? "") : undefined;
  if (one) message += versionLines(one.current ?? 0, shownTo(world, ctx, one).versions);
  return { message, resultJson: JSON.stringify(page) };
}

/** versionLines: the versions under the one artifact.list names, newest first. */
function versionLines(current: number, versions: { number: number; createdAt: string; size: number; threadId?: string }[]): string {
  const at = (iso: string) => {
    const d = new Date(iso), two = (n: number) => String(n).padStart(2, "0");
    return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  };
  if (versions.length === 0) return "";
  return "\nversions:" + [...versions].reverse().map((v) => `\n${v.number === current ? "*" : " "} ${String(v.number)}  ${at(v.createdAt)}  ${byteSize(v.size)}${v.threadId ? ` by ${v.threadId}` : ""}`).join("");
}

/** keptVersion: the record as version n was kept, its files the kept copies. */
function keptVersion(world: World, rec: MockArtifact, n: number): MockArtifact {
  const v = rec.versions?.find((x) => x.number === n);
  if (!v) world.artifacts.keptFile(rec.id, n, 0); // says which versions it has
  const files = rec.files.flatMap((_f, i) => (v?.texts[i] === null ? [] : [world.artifacts.keptFile(rec.id, n, i)]));
  return { ...rec, files, givenTitle: `${titleOf(rec)}, version ${String(n)}` };
}

function open(world: World, ctx: Ctx, a: Args) {
  const versioned = a.version !== undefined;
  const found = checked(world, ctx, a.artifact ?? "");
  const rec = versioned ? keptVersion(world, found, Number(a.version)) : found;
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
  if (versioned) params.version = a.version ?? "";
  const { message, existing, focused, tab, rev } = openItemTab(world, ctx, a, t?.id ?? "", kind, params);
  if (t) {
    world.artifacts.link(rec.id, t.id, callerIsUser(ctx) ? "user" : "open", true);
    // A kept version is no page that a thread shows.
    if (rec.kind === "page" && !versioned) world.pages.shown(file, t.id);
  }
  return Promise.resolve(navigated({ message, resultJson: JSON.stringify({ existing, focused }) }, focused, tab, rev));
}

/** cutTitle: at most most characters of it. */
function cutTitle(title: string, most: number): string {
  const chars = Array.from(title);
  return chars.length <= most ? title : `${chars.slice(0, most - 1).join("")}…`;
}

function edit(world: World, ctx: Ctx, a: Args) {
  const said = (name: string) => (givenArg(ctx, name) || blankArg(ctx, name) ? (a[name] ?? "") : undefined);
  const texts = { title: said("title"), description: said("description"), icon: said("icon") };
  const version = a.version === undefined ? undefined : Number(a.version);
  if (Object.values(texts).every((v) => v === undefined) && version === undefined) {
    throw new CommandError("invalid", "nothing to change: give a title, a description, an icon or a version");
  }
  const id = a.artifact ?? "";
  checked(world, ctx, id);
  const restored = version === undefined ? undefined : world.artifacts.restore(id, version);
  const rec = Object.values(texts).some((v) => v !== undefined) ? world.artifacts.describe(id, texts) : world.artifacts.get(id);
  const message = restored ? restoredLines(rec, restored) : `changed artifact ${rec.id}: ${titleOf(rec)}`;
  return Promise.resolve({ message, resultJson: JSON.stringify(shownTo(world, ctx, rec)) });
}

/** restoredLines: what artifact.edit --version did. */
function restoredLines(rec: MockArtifact, r: Restored): string {
  const lines = [`artifact ${rec.id} is at version ${String(rec.current ?? 0)}: ${rec.files.join(", ")}`];
  if (r.kept.length > 0) lines.push(`what its files held is kept as version ${r.kept.map(String).join(" and ")}`);
  if (r.left.length > 0) lines.push(`left as they are, as that version has none: ${r.left.join(", ")}`);
  if (r.working.length > 0) lines.push(`in a turn now, and may write over it: ${r.working.join(", ")}`);
  return lines.join("\n");
}

/** savedArtifact: by its id, or the one the file at --path is (made one when saving). */
function savedArtifact(world: World, ctx: Ctx, a: Args, adopt: boolean): MockArtifact | undefined {
  const id = a.artifact ?? "", path = a.path ?? "";
  if (id && path) throw new CommandError("invalid", "give the artifact or --path, not both");
  if (id) return checked(world, ctx, id);
  if (!path) throw new CommandError("invalid", "give the artifact (its id), or --path to its file");
  artifactsKeptFor(world, ctx)?.checkFiles([path]);
  return adopt ? world.artifacts.adopt(path) : world.artifacts.find(path)[0];
}

/** Of the record whole (the world's), not of what the caller is shown of it. */
const goesWhenUnsaved = (rec: MockArtifact) => !!rec.saved && rec.links.length === 0;

/** artifactName: how a question names rec, its title in quotes, else its file's name, else its id. */
function artifactName(rec: MockArtifact): string {
  const title = titleOf(rec);
  if (title) return `“${title}”`;
  const file = rec.files[0] ?? "";
  return file ? file.slice(file.lastIndexOf("/") + 1) : rec.id;
}

/** deletingWhat: what deleting the artifact deletes ("Its versions are deleted.") and what of it stays (" ~/notes/board.html stays."). */
function deletingWhat(world: World, id: string): [what: string, left: string] {
  let d;
  try { d = world.artifacts.deleting(id); } catch { return ["", ""]; }
  const what = d.versions > 0 ? "Its versions are deleted." : d.files.length === 1 ? "Its file is deleted." : d.files.length > 1 ? "Its files are deleted." : "";
  return [what, d.left.length > 0 ? ` ${d.left.map(tildePath).join(", ")} ${d.left.length > 1 ? "stay" : "stays"}.` : ""];
}

function saveVerb(world: World) {
  const tryFind = (ctx: Ctx, a: Args) => {
    try { return savedArtifact(world, ctx, a, false); } catch { return undefined; }
  };
  return verb("artifact.save", {
    confirmIf: (ctx, a) => {
      const rec = tryFind(ctx, a);
      return !!rec && a.saved === "false" && goesWhenUnsaved(rec);
    },
    confirm: (ctx, a) => {
      const rec = tryFind(ctx, a);
      if (!rec) return "";
      const [, left] = deletingWhat(world, rec.id);
      return [`Delete ${artifactName(rec)}?`, `No thread uses it, so taking it out of the library deletes it.${left}`];
    },
    run: (ctx, a) => {
      const saved = a.saved !== "false";
      let rec = savedArtifact(world, ctx, a, saved);
      if (!rec) throw new CommandError("invalid", `no artifact has the file ${a.path ?? ""}`);
      if (!saved && goesWhenUnsaved(rec) && !confirmedIn(ctx)) {
        throw new CommandError("invalid", `no thread links artifact ${rec.id} now, so taking it out deletes it: ask again`);
      }
      rec = world.artifacts.saveArtifact(rec.id, saved);
      const message = saved ? `saved artifact ${rec.id}: ${titleOf(rec)}, at version ${String(rec.current ?? 0)}`
        : rec.links.length === 0 ? `took artifact ${rec.id} out of the library and deleted it: no thread linked it`
        : artifactsKeptFor(world, ctx)?.kept(rec) ? `took artifact ${rec.id} out of the library: it is not listed for you any more`
        : `took artifact ${rec.id} out of the library: it goes with the last thread that links it`;
      return Promise.resolve({ message, resultJson: JSON.stringify(shownTo(world, ctx, rec)) });
    },
  });
}

function deleteVerb(world: World) {
  return verb("artifact.delete", {
    confirm: (ctx, a) => {
      try {
        const rec = checked(world, ctx, a.artifact ?? "");
        const [what, left] = deletingWhat(world, rec.id);
        return [`Delete ${artifactName(rec)}?`, `${`${what} This cannot be undone.`.trim()}${left}`];
      } catch { return ""; }
    },
    run: (ctx, a) => {
      const id = a.artifact ?? "";
      checked(world, ctx, id);
      const d = world.artifacts.deleteArtifact(id);
      const message = `deleted artifact ${id}` + (d.left.length > 0 ? `\nleft where they are: ${d.left.join(", ")}` : "");
      return Promise.resolve({ message, resultJson: JSON.stringify({ deleted: d.files, left: d.left, versions: d.versions }) });
    },
  });
}

function link(world: World, ctx: Ctx, a: Args) {
  if (!a.thread) throw new CommandError("invalid", "needs a thread (--thread, or run it inside a thread)");
  const t = world.thread(a.thread), linked = a.linked !== "false", name = t.name || t.id;
  checked(world, ctx, a.artifact ?? "");
  const { artifact, changed } = world.artifacts.link(a.artifact ?? "", t.id, "manual", linked);
  const message = linked
    ? changed ? `linked artifact ${artifact.id} to thread ${name}` : `artifact ${artifact.id} is linked to thread ${name} already`
    : changed ? `took artifact ${artifact.id} off thread ${name}` : `artifact ${artifact.id} is not linked to thread ${name}`;
  return Promise.resolve({ message, resultJson: JSON.stringify({ threadId: t.id, changed, artifact: shownTo(world, ctx, artifact) }) });
}

export const commands: AreaCommands = (world): CommandEntry[] => {
  world.ids.listers.artifact ??= (ctx) => {
    const kept = artifactsKeptFor(world, ctx);
    return world.artifacts.ids().filter((id) => !kept?.kept(world.artifacts.get(id)));
  };
  // The CLI outside a thread too, so it reaches "needs a thread" (and works there with --thread).
  const hasThreadOrCLI = (c: Ctx) => !c?.activeView || Boolean(c.activeThreadId);
  return [
    verb("artifact.attach", { when: hasThreadOrCLI, run: (ctx, a) => attach(world, ctx, a) }),
    verb("artifact.list", { run: (ctx, a) => list(world, ctx, a) }),
    verb("artifact.open", { run: (ctx, a) => open(world, ctx, a) }),
    verb("artifact.edit", { run: (ctx, a) => edit(world, ctx, a) }),
    saveVerb(world),
    deleteVerb(world),
    verb("thread.artifact.link", { when: hasThreadOrCLI, run: (ctx, a) => link(world, ctx, a) }),
    // thread.visual.add (commands_view_visual.go).
    verb("thread.visual.add", {
      when: hasThreadOrCLI,
      run: (_ctx, a) => {
        const thread = a.thread ?? "";
        if (!thread) throw new CommandError("invalid", "needs a thread (--thread, or run it inside a thread)");
        if (!a.html?.trim()) throw new CommandError("invalid", "needs nonblank HTML");
        world.thread(thread);
        const item = world.logs.showVisual(thread, a.html, a.title ?? "").id ?? "";
        return Promise.resolve({ message: `shown visual ${item} in thread ${thread}`, resultJson: JSON.stringify({ threadId: thread, itemId: item }) });
      },
    }),
  ];
};

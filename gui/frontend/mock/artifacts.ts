/**
 * The artifacts (internal/store/artifact): a record of each page, document or set of images that a
 * thread attached or somebody opened as a page, found by its id or by the path of its file, with the
 * threads that link it. A link goes up to the threads above, and one that was taken off comes back
 * only by an edit, the user or by hand. A saved one keeps versions (versions.go, restore.go): here
 * the text of each file, written where Store.KeptFile names it when a tab opens one.
 */
import { randomBytes } from "node:crypto";
import { Code, ConnectError } from "@connectrpc/connect";
import { CommandError } from "./errors";
import { detectMime } from "./files";
import { HOME } from "./filesystem";
import { cleanAbs, guarded, VERSIONS_ROOT, within } from "./fsRules";
import { goQuote } from "./invoke";
import { Hub } from "./hub";
import { PAGES_ROOT } from "./pages";

export type ArtifactKind = "page" | "document" | "images";
export type LinkSource = "attach" | "edit" | "open" | "user" | "manual" | "child";

interface Link {
  threadId: string;
  source: LinkSource;
  viaThreadId?: string;
  linkedAt: Date;
  /** Somebody took it off by hand. */
  off?: boolean;
}

/** A version: its number, when, its size, the thread whose turn made it, and each file's text (null: it was not there). */
export interface MockVersion {
  number: number;
  createdAt: Date;
  size: number;
  threadId: string;
  texts: (string | null)[];
}

/** artifact.MaxVersions. */
export const MAX_VERSIONS = 10;

export interface MockArtifact {
  id: string;
  kind: ArtifactKind;
  /** The title somebody gave it, and what its file calls itself. */
  givenTitle: string;
  fileTitle: string;
  description: string;
  icon: string;
  files: string[];
  links: Link[];
  projectIds: string[];
  createdAt: Date;
  updatedAt: Date;
  /** In the library; the current version, 0 for none; the versions kept; the last number given. */
  saved?: boolean;
  current?: number;
  versions?: MockVersion[];
  lastVersion?: number;
}

/** What the artifacts need of the rest of the world. */
export interface ArtifactWorld {
  /** Who made the thread, and the projects it works in; undefined for one that is gone. */
  thread: (id: string) => { createdBy: string; projectIds: string[] } | undefined;
  resolve: (path: string) => string;
  kindAt: (path: string) => "file" | "dir" | undefined;
  textOf: (path: string) => string | null;
  filesUnder: (dir: string) => string[];
  write: (path: string, text: string) => void;
  remove: (path: string) => void;
  /** The thread is in a turn, or waits on the user. */
  inTurn: (id: string) => boolean;
}

export interface Attachment {
  id?: string;
  files: string[];
  title?: string;
  description?: string;
  icon?: string;
}

const MAX_IMAGES = 200, MAX_DESCRIPTION = 1024, MAX_ICON = 64, MAX_TITLE = 200;
const WHAT: Record<ArtifactKind, string> = { page: "a page", document: "a document", images: "images" };

const invalid = (why: string) => new CommandError("invalid", `invalid argument: ${why}`);
const notFound = (why: string) => new CommandError("notfound", `not found: ${why}`);
const unknown = (id: string) => notFound(`no artifact ${id}`);

/** artifact.KindOf, without the prefix of the store's error. */
export function kindOf(paths: string[]): ArtifactKind {
  const refuse = (why: string) => new CommandError("invalid", why);
  if (paths.length === 0) throw refuse("no file");
  if (paths.length > MAX_IMAGES) throw refuse(`${String(paths.length)} images, at most ${String(MAX_IMAGES)}: attach the ones that matter`);
  const kinds = paths.map((p): ArtifactKind => {
    if (/\.html?$/i.test(p)) return "page";
    if (/\.(md|markdown)$/i.test(p)) return "document";
    if (detectMime(p, "").startsWith("image/")) return "images";
    throw refuse(`${p} is no page (.html), document (.md) or image: view.open.file shows any other file in a tab`);
  });
  if (kinds.length > 1 && kinds.some((k) => k !== "images")) {
    throw refuse("several files are one artifact only if all of them are images: attach a page or a document by itself");
  }
  return kinds[0] ?? "images";
}

function oneLine(text: string): string {
  const line = text.trim().split(/\s+/u).join(" "), chars = Array.from(line);
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE - 1).join("")}…` : line;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

export const titleOf = (a: MockArtifact): string => a.givenTitle || a.fileTitle;
const listed = (a: MockArtifact): boolean => !!a.saved || a.links.some((l) => !l.off);
export const linkedBy = (a: MockArtifact, thread: string): boolean => a.links.some((l) => l.threadId === thread && !l.off);

/** An artifact as every read and command gives it (publicrecord.Artifact). */
export function artifactRecord(a: MockArtifact) {
  return {
    id: a.id, kind: a.kind, title: titleOf(a), ...(a.description && { description: a.description }), ...(a.icon && { icon: a.icon }), files: a.files,
    threads: a.links.filter((l) => !l.off).map(({ threadId, source, viaThreadId, linkedAt }) => ({ threadId, source, ...(viaThreadId && { viaThreadId }), linkedAt: linkedAt.toISOString() })),
    projectIds: a.projectIds, createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString(),
    saved: !!a.saved, ...(a.current ? { current: a.current } : {}),
  };
}

/** Artifact with its versions (publicrecord.ArtifactWithVersions). */
export function artifactWithVersions(a: MockArtifact) {
  const versions = (a.versions ?? []).map((v) => ({ number: v.number, createdAt: v.createdAt.toISOString(), size: v.size, ...(v.threadId && { threadId: v.threadId }) }));
  // Left out of the JSON when there are none, as omitempty does.
  return { ...artifactRecord(a), versions: versions.length > 0 ? versions : undefined };
}

/** What Restore did: the versions it kept of what the files held, the files the version has not, the threads in a turn. */
export interface Restored { kept: number[]; left: string[]; working: string[] }

/** What deleting one deletes and leaves (artifact.Deleting). */
export interface Deleting { files: string[]; left: string[]; versions: number }

const sameTexts = (a: (string | null)[], b: (string | null)[]) => a.length === b.length && a.every((t, i) => t === b[i]);

export class MockArtifacts {
  private records = new Map<string, MockArtifact>();
  /** Told of the ids whose records changed, came or went. */
  readonly changes = new Hub<string[]>();
  private last = 0;

  constructor(private readonly world: ArtifactWorld) {}

  reset(): void {
    this.records.clear();
  }

  ids(): string[] {
    return [...this.records.keys()];
  }

  /** The record, also of one that no thread links any more. */
  get(id: string): MockArtifact {
    const a = this.records.get(id);
    if (!a) throw unknown(id);
    return a;
  }

  /** Those that a thread links, the latest change first. */
  list(): MockArtifact[] {
    return [...this.records.values()].filter(listed).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? -1 : 1));
  }

  find(path: string): MockArtifact[] {
    if (!path.startsWith("/")) return [];
    const real = this.world.resolve(cleanAbs(path));
    return [...this.records.values()].filter((a) => a.files.includes(real));
  }

  /** A time after every earlier one, so that the list has an order. */
  private now(): Date {
    this.last = Math.max(Date.now(), this.last + 1);
    return new Date(this.last);
  }

  /** The files as records name them: each is there, is a file, and may be read by a page (onDisk). */
  private onDisk(kind: ArtifactKind, paths: string[]): string[] {
    const out = new Set<string>();
    for (const given of paths) {
      if (!given.startsWith("/")) throw invalid(`${goQuote(given)} is not an absolute path`);
      const path = cleanAbs(given);
      const real = this.world.resolve(path);
      const inside = (p: string) => p.startsWith(`${HOME}/`) || p.startsWith(`${PAGES_ROOT}/`);
      if (kind === "page" && (!inside(path) || !inside(real))) {
        throw invalid(`${path} ${inside(path) ? "links outside" : "is outside"} your home directory, and a page must be under it: write it to your pages directory ($CODE_FOUNDRY_PAGES) or elsewhere under home, or show it without the bridge in a tab with view.open.file`);
      }
      const at = this.world.kindAt(path);
      if (at === undefined) throw kind === "page" ? new CommandError("notfound", `no file at ${path}`) : notFound(`no file at ${path}`);
      if (guarded(path) || guarded(real)) throw new ConnectError(`guarded: ${path} is in a protected folder (Code Foundry's own data, credentials or ~/Library)`, Code.PermissionDenied);
      if (at === "dir") throw invalid(kind === "page" ? `${path} is a directory, not a file: attach a page in it by its own path` : `${path} is not a file`);
      out.add(real);
    }
    return [...out];
  }

  /** What the files call themselves (titleOf). */
  private fileTitle(kind: ArtifactKind, files: string[]): string {
    if (files.length > 1) return `${String(files.length)} images`;
    const file = files[0] ?? "", name = file.slice(file.lastIndexOf("/") + 1);
    if (kind === "images") return name;
    let text = this.world.textOf(file) ?? "", title: string;
    if (kind === "page") title = (/<title[^>]*>(.*?)<\/title>/is.exec(text)?.[1] ?? "").replace(/&(#39|\w+);/g, (all, e: string) => ENTITIES[e] ?? all);
    else {
      const meta = /^---\r?\n(.*?)\r?\n---\r?\n/s.exec(text);
      title = (/^title:[ \t]*(.+?)[ \t]*$/m.exec(meta?.[1] ?? "")?.[1] ?? "").replace(/^["']+|["']+$/g, "");
      text = text.slice(meta?.[0].length ?? 0);
      title ||= /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(text)?.[1] ?? "";
    }
    return oneLine(title) || name;
  }

  private checked(title: string, description: string, icon: string) {
    const texts = { title: oneLine(title), description: description.trim(), icon: icon.trim().toLowerCase() };
    if (Array.from(texts.description).length > MAX_DESCRIPTION) throw invalid(`the description has more than ${String(MAX_DESCRIPTION)} characters`);
    if (Array.from(texts.icon).length > MAX_ICON) throw invalid(`the icon has more than ${String(MAX_ICON)} characters`);
    return texts;
  }

  private known(thread: string): void {
    if (!this.world.thread(thread)) throw notFound(`no thread ${thread}`);
  }

  /** Saves the records and tells who watches them; one without a link goes. */
  private save(...changed: MockArtifact[]): void {
    if (changed.length === 0) return;
    for (const a of changed) {
      const threads = a.links.filter((l) => !l.off).flatMap((l) => this.world.thread(l.threadId) ?? []);
      if (threads.length > 0) a.projectIds = [...new Set(threads.flatMap((t) => t.projectIds))].sort();
      if (a.links.length > 0 || a.saved) this.records.set(a.id, a);
      else this.records.delete(a.id);
    }
    this.changes.publish(changed.map((a) => a.id));
  }

  /** The artifact that the files are, linked to the thread (Store.Attach). */
  attach(thread: string, source: LinkSource, a: Attachment): { artifact: MockArtifact; linked: boolean } {
    const kind = kindOf(a.files), texts = this.checked(a.title ?? "", a.description ?? "", a.icon ?? ""), files = this.onDisk(kind, a.files);
    this.known(thread);
    const same = [...this.records.values()].filter((r) => r.kind === kind && r.files.length === files.length && r.files.every((f) => files.includes(f)))
      .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime())[0];
    let was = same;
    if (a.id) {
      was = this.get(a.id);
      if (was.kind !== kind) throw invalid(`artifact ${a.id} is ${WHAT[was.kind]}, not ${WHAT[kind]}`);
      if (kind !== "images" && same && same !== was) throw invalid(`${files[0] ?? ""} is a file of artifact ${same.id} already`);
    }
    const now = this.now();
    const next: MockArtifact = {
      ...(was ?? { id: `a-${randomBytes(6).toString("hex")}`, kind, givenTitle: "", description: "", icon: "", projectIds: [], createdAt: now }),
      files, fileTitle: this.fileTitle(kind, files), links: [...(was?.links ?? [])], updatedAt: now,
    };
    next.givenTitle = texts.title || next.givenTitle;
    next.description = texts.description || next.description;
    next.icon = texts.icon || next.icon;
    this.addLink(next, thread, source, now);
    this.save(next);
    return { artifact: next, linked: linkedBy(next, thread) };
  }

  /** Links a to the thread and to those above it (draft.link). */
  private addLink(a: MockArtifact, thread: string, source: LinkSource, linkedAt: Date): boolean {
    const one = (l: Link) => {
      const had = a.links.find((x) => x.threadId === l.threadId);
      if (had && (!had.off || !["edit", "user", "manual"].includes(l.source))) return false;
      a.links = [...a.links.filter((x) => x !== had), l];
      return true;
    };
    if (!one({ threadId: thread, source, linkedAt })) return false;
    const seen = new Set([thread]);
    for (let child = thread; ;) {
      const up = this.world.thread(child)?.createdBy ?? "";
      if (!up || seen.has(up) || !this.world.thread(up)) return true;
      seen.add(up);
      one({ threadId: up, source: "child", viaThreadId: child, linkedAt });
      child = up;
    }
  }

  link(id: string, thread: string, source: LinkSource, linked: boolean): { artifact: MockArtifact; changed: boolean } {
    const a = this.get(id);
    this.known(thread);
    const next = { ...a, links: a.links.map((l) => ({ ...l })) };
    let changed: boolean;
    if (linked) changed = this.addLink(next, thread, source, this.now());
    else {
      const l = next.links.find((x) => x.threadId === thread && !x.off);
      if (l) l.off = true;
      changed = l !== undefined;
    }
    if (changed) this.save(next);
    return { artifact: this.get(id), changed };
  }

  /** Store.Describe: undefined stays, and "" takes a text away. */
  describe(id: string, t: { title?: string | undefined; description?: string | undefined; icon?: string | undefined }): MockArtifact {
    const a = this.get(id);
    const texts = this.checked(t.title ?? a.givenTitle, t.description ?? a.description, t.icon ?? a.icon);
    if (texts.title === a.givenTitle && texts.description === a.description && texts.icon === a.icon) return a;
    const next = { ...a, givenTitle: texts.title, description: texts.description, icon: texts.icon, updatedAt: this.now() };
    this.save(next);
    return next;
  }

  /** A file was opened from the thread (Store.Opened): a page or a document in a thread's folder of artifacts is made one. */
  opened(thread: string, path: string, source: LinkSource): void {
    if (!thread || !this.world.thread(thread)) return;
    const found = this.find(path);
    if (found.length === 0) {
      if (!cleanAbs(path).startsWith(`${PAGES_ROOT}/s-`) || !/\.(html?|md|markdown)$/i.test(path)) return;
      try { this.attach(thread, source, { files: [path] }); } catch { /* it is none then */ }
      return;
    }
    for (const a of found) this.link(a.id, thread, source, true);
  }

  /** The thread's Claude edited the file (Store.Edited). */
  edited(thread: string, path: string): void {
    if (!this.world.thread(thread)) return;
    this.save(...this.find(path).map((a) => {
      const updatedAt = this.now(), next = { ...a, links: [...a.links], fileTitle: this.fileTitle(a.kind, a.files), updatedAt };
      this.addLink(next, thread, "edit", updatedAt);
      return next;
    }));
  }

  /** Store.DeletedWith: the files in the folders of these threads, where no artifact of another thread is. */
  deletedWith(threads: string[]): string[] {
    const all = [...this.records.values()];
    return threads.flatMap((id) => {
      const dir = `${PAGES_ROOT}/${id}/`, inside = all.filter((a) => a.files.some((f) => f.startsWith(dir)));
      if (inside.some((a) => a.links.some((l) => !threads.includes(l.threadId)))) return [];
      return this.world.filesUnder(dir.slice(0, -1)).filter((p) => /\.(html?|md|markdown)$/i.test(p) || inside.some((a) => a.files.includes(p)));
    });
  }

  /** The record of the file, made without a thread if it is none (Store.Adopt). */
  adopt(path: string): MockArtifact {
    const found = this.find(path)[0];
    if (found) return found;
    const kind = kindOf([path]), files = this.onDisk(kind, [path]), now = this.now();
    const a: MockArtifact = { id: `a-${randomBytes(6).toString("hex")}`, kind, givenTitle: "", fileTitle: this.fileTitle(kind, files), description: "", icon: "", files, links: [], projectIds: [], createdAt: now, updatedAt: now };
    this.records.set(a.id, a);
    return a;
  }

  /** The files as they are now, a version if they differ from every kept one (keepNow): its number, or 0. */
  private keepNow(a: MockArtifact, by: string, current: boolean): MockArtifact {
    const texts = a.files.map((f) => this.world.textOf(f));
    if (texts.every((t) => t === null)) return a;
    const versions = [...(a.versions ?? [])];
    if (current && versions.some((v) => v.number === a.current && sameTexts(v.texts, texts))) return a;
    const number = (a.lastVersion ?? 0) + 1;
    versions.push({ number, createdAt: this.now(), size: texts.reduce((n, t) => n + new TextEncoder().encode(t ?? "").length, 0), threadId: by, texts });
    const next = { ...a, versions, lastVersion: number, current: current ? number : a.current ?? 0 };
    // The last ten, and always the current one.
    next.versions = versions.filter((v, i) => i >= versions.length - MAX_VERSIONS || v.number === next.current);
    return next;
  }

  /** Store.Save. */
  saveArtifact(id: string, saved: boolean): MockArtifact {
    const a = this.get(id);
    if (!saved) {
      if (!a.saved) return a;
      const next = { ...a, saved: false, updatedAt: this.now() };
      this.save(next);
      return next;
    }
    const maker = [...a.links].filter((l) => l.source === "attach" || l.source === "edit").sort((x, y) => x.linkedAt.getTime() - y.linkedAt.getTime()).pop()?.threadId ?? "";
    const next = { ...this.keepNow(a, maker, true), saved: true };
    if (!a.saved) next.updatedAt = this.now();
    this.save(next);
    return next;
  }

  /** Where file i of version n is kept (Store.KeptFile), written there for a tab to read. */
  keptFile(id: string, n: number, i: number): string {
    const a = this.get(id), v = a.versions?.find((x) => x.number === n);
    if (!v) throw notFound(`artifact ${id} has no version ${String(n)}${this.versionsHint(a)}`);
    const text = v.texts[i];
    if (text === undefined || text === null) throw notFound(`version ${String(n)} of artifact ${id} has no file ${String(i)}`);
    const file = a.files[i] ?? "", path = `${VERSIONS_ROOT}/${id}/${String(n)}/${String(i)}/${file.slice(file.lastIndexOf("/") + 1)}`;
    if (this.world.textOf(path) !== text) this.world.write(path, text);
    return path;
  }

  private versionsHint(a: MockArtifact): string {
    const n = (a.versions ?? []).map((v) => String(v.number));
    if (n.length === 0) return ": it has none, since it was never saved";
    return ` (it has ${n.length === 1 ? n[0] ?? "" : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1] ?? ""}`})`;
  }

  /** Store.Restore: what the files hold, if it is no version, is kept first. */
  restore(id: string, n: number): Restored {
    let a = this.get(id);
    const v = a.versions?.find((x) => x.number === n);
    if (!v) throw notFound(`artifact ${id} has no version ${String(n)}${this.versionsHint(a)}`);
    if (v.texts.length !== a.files.length) throw invalid(`version ${String(n)} of artifact ${id} has ${String(v.texts.length)} files, and it has ${String(a.files.length)} now`);
    const present = a.files.map((f) => this.world.textOf(f)), kept: number[] = [];
    const known = present.every((t) => t === null) || (a.versions ?? []).some((x) => sameTexts(x.texts, present));
    if (!known) {
      a = this.keepNow(a, this.otherEditor(a), false);
      kept.push(a.lastVersion ?? 0);
    }
    const left: string[] = [];
    v.texts.forEach((text, i) => {
      const f = a.files[i] ?? "";
      if (text === null) left.push(f);
      else if (this.world.textOf(f) !== text) this.world.write(f, text);
    });
    const next = { ...a, current: n, fileTitle: this.fileTitle(a.kind, a.files), updatedAt: this.now() };
    this.save(next);
    return { kept, left, working: next.links.filter((l) => !l.off && this.world.inTurn(l.threadId)).map((l) => l.threadId) };
  }

  /** The thread in a turn that links it, which made the change, or "". */
  private otherEditor(a: MockArtifact): string {
    return a.links.find((l) => !l.off && this.world.inTurn(l.threadId))?.threadId ?? "";
  }

  /** What Delete would delete: its files in the artifacts folder that no other one has, and what stays. */
  deleting(id: string): Deleting {
    const a = this.get(id), others = [...this.records.values()].filter((o) => o.id !== id), out: Deleting = { files: [], left: [], versions: a.versions?.length ?? 0 };
    for (const f of a.files) {
      if (within(PAGES_ROOT, f) && !others.some((o) => o.files.includes(f))) out.files.push(f);
      else out.left.push(f);
    }
    return out;
  }

  /** Store.Delete, whichever threads link it. */
  deleteArtifact(id: string): Deleting {
    const d = this.deleting(id);
    this.records.delete(id);
    for (const f of d.files) this.world.remove(f);
    this.world.remove(`${VERSIONS_ROOT}/${id}`);
    this.changes.publish([id]);
    return d;
  }

  threadRemoved(thread: string): void {
    this.save(...[...this.records.values()].filter((a) => a.links.some((l) => l.threadId === thread)).map((a) => ({ ...a, links: a.links.filter((l) => l.threadId !== thread) })));
  }
}

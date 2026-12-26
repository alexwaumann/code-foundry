/**
 * The files of plugin packages that this window holds, one copy of each, by package session
 * (FrontendPage.package_session: one package of one run of the plugin, which does not change). The
 * pages of a package share its assets, and its files are decoded and base64 encoded once per
 * package rather than at every open. The daemon leaves the files out of a page's view when the
 * window says that it holds that session (SurfaceRef.held_package).
 */
import { base64Encode } from "@bufbuild/protobuf/wire";

export interface PackageFiles {
  /** The package's HTML files by path: a surface's entry is one of them. */
  htmls: Readonly<Record<string, string>>;
  /** Every other file, as a page's document gets them (PluginPage.bundle.assets). */
  assets: Readonly<Record<string, { mime: string; data: string }>>;
}

/** How many sessions of one plugin are kept: a stream that began with the old one may still send views of it. */
const KEPT = 2;

const bySession = new Map<string, PackageFiles>();
const listeners = new Set<() => void>();
/** A plugin's sessions, the newest last. */
const sessionsOf = new Map<string, string[]>();

/** Keeps the files of a package that came from the daemon, once; the copy kept is the one to use. */
export function rememberPackage(plugin: string, session: string, files: Readonly<Record<string, { mime: string; data: Uint8Array }>>): PackageFiles {
  const known = bySession.get(session);
  if (known) return known;
  const htmls: Record<string, string> = {};
  const assets: Record<string, { mime: string; data: string }> = {};
  for (const [path, f] of Object.entries(files)) {
    if (f.mime === "text/html") htmls[path] = new TextDecoder().decode(f.data);
    else assets[path] = { mime: f.mime, data: base64Encode(f.data) };
  }
  const pkg = { htmls, assets };
  bySession.set(session, pkg);
  const sessions = [...(sessionsOf.get(plugin) ?? []).filter((s) => s !== session), session];
  for (const old of sessions.splice(0, Math.max(0, sessions.length - KEPT))) bySession.delete(old);
  sessionsOf.set(plugin, sessions);
  for (const l of listeners) l();
  return pkg;
}

/** Calls listener when a package that this window did not hold comes. */
export function onPackage(listener: () => void) {
  listeners.add(listener);
}

export function packageFiles(session: string): PackageFiles | undefined {
  return bySession.get(session);
}

/** The session of the plugin's package whose files this window holds, the newest; "" for none. */
export function heldPackage(plugin: string): string {
  return sessionsOf.get(plugin)?.at(-1) ?? "";
}

/** The plugins whose packages this window holds. */
export function heldPlugins(): string[] {
  return [...sessionsOf.keys()];
}

/** The plugin was updated, turned off or failed: none of its packages is any more. */
export function forgetPackages(plugin: string) {
  for (const s of sessionsOf.get(plugin) ?? []) bySession.delete(s);
  sessionsOf.delete(plugin);
}

/** Tests. */
export function resetPackages() {
  bySession.clear();
  sessionsOf.clear();
  listeners.clear();
}

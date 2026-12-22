/**
 * The page reads that find files: by name, by text, by a path in a text, and the folders, ignored
 * files and skills of checkouts (internal/pageop file_search.go), over the app's own searches
 * without what a page may not read.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { SkillScope } from "../src/gen/codefoundry/v1/filesystem_pb";
import type { ReadTypes, TextMatches } from "../src/pagelib/operations";
import { listDirectories, listSkills, resolveSources, searchFiles, sourceEntries, type SearchSource } from "./filesystem";
import { checkPageRead, cleanAbs, pageRefused, resolveReadPath } from "./fsRules";
import { MAX_WORDS, words as fuzzyWords } from "./fuzzy";
import { suggestIncludeIgnored } from "./includeIgnored";
import { afterItem, cursor, moved } from "./gitCompare";
import { goQuote } from "./invoke";
import { limited } from "./pageOwnReads";
import { probe } from "./pageFiles";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { Answer } from "./pageReads";
import { searchText } from "./textSearch";
import type { World } from "./world";

/** plugin.MaxReadBytes, less room for what is not a file (listPageBytes). */
const PAGE_BYTES = 1 << 20;

const hidden = (abs: string) => pageRefused(cleanAbs(abs));
const includes = (world: World) => world.settings.list("files.include_ignored");

function disk(world: World) {
  if (!world.files) throw pageReadFailed("this world has no files");
  return world.files;
}

/** pageop.checkCheckouts. */
function checkCheckouts(paths: readonly string[], least = 1): void {
  if (paths.length < least || paths.length > 16) throw pageReadRefused(`expected the paths of ${String(least)} to 16 checkouts`);
  const bad = paths.find((p) => !p.startsWith("/"));
  if (bad !== undefined) throw pageReadRefused(`the checkout ${goQuote(bad)} is not an absolute path`);
}

/** Deps.sourceAt: the registered checkout at a path. */
function sourceAt(world: World, path: string): SearchSource {
  const at = cleanAbs(path);
  const project = [...world.projects.values()].find((p) => p.path === at || p.worktrees.some((w) => w.path === at));
  if (!project) throw pageReadFailed(`no project has a checkout at ${path}`, "not-found");
  checkPageRead(at);
  return { projectId: project.id, path: at };
}

export const fileSearchReads: Readonly<Record<string, Answer>> = {
  "file.match": ({ world, args }) => {
    const { checkouts, query = "", filesOnly = false, limit } = args as unknown as ReadTypes["file.match"][0];
    const n = fuzzyWords(query).length;
    if (n > MAX_WORDS) throw pageReadRefused(`query has ${String(n)} words, at most ${String(MAX_WORDS)}`);
    const most = limited(limit, 50, 200);
    checkCheckouts(checkouts);
    const sources = checkouts.map((path) => sourceAt(world, path));
    const { matches = [], truncated, includedCapped } = searchFiles(world.projects, { projectId: "", path: "", query, limit: most, sources, filesOnly }, includes(world), hidden);
    return { items: matches.map(({ isDir, ...m }) => ({ ...m, dir: isDir })), more: truncated, includedCapped };
  },
  "file.match.text": async ({ world, args, signal }): Promise<TextMatches> => {
    const { checkouts, query, matchCase = false, wholeWord = false, regex = false, limit } = args as unknown as ReadTypes["file.match.text"][0];
    if (!query) throw pageReadRefused("query is empty");
    const most = limited(limit, 500, 2000);
    checkCheckouts(checkouts);
    const files = disk(world), sources = checkouts.map((path) => sourceAt(world, path));
    const out: TextMatches = { items: [], more: false, timedOut: false, caseSensitive: false, includedCapped: false };
    let lines = 0, size = 0;
    for await (const m of searchText(world.projects, { sources, query, matchCase, wholeWord, regex }, includes(world), (abs) => files.textOf(abs), signal, hidden)) {
      for (const f of out.more ? [] : (m.files ?? [])) {
        const all = f.lines ?? [], shown = all.slice(0, most - lines);
        size += JSON.stringify(shown).length;
        if (!shown.length || (size > PAGE_BYTES && out.items.length)) {
          out.more = true;
          break;
        }
        out.items.push({
          projectId: f.projectId ?? "", checkout: f.checkout ?? "", path: f.path ?? "", ignored: f.ignored ?? false,
          lines: {
            items: shown.map((l) => ({
              line: l.line ?? 0, text: l.text ?? "", ranges: (l.ranges ?? []).map((r) => ({ start: r.start ?? 0, end: r.end ?? 0 })), truncatedStart: l.cutStart ?? false, truncatedEnd: l.cutEnd ?? false,
            })),
            more: !!f.lineCountCapped || shown.length < (f.lineCount ?? 0), ...(!f.lineCountCapped && { total: f.lineCount ?? 0 }),
          },
        });
        lines += shown.length;
        out.more = shown.length < all.length;
      }
      if (m.summary) {
        out.more ||= m.summary.totalCapped ?? false;
        out.caseSensitive = m.summary.caseSensitive ?? false;
        out.includedCapped = m.summary.includedCapped ?? false;
      }
    }
    return out;
  },
  "file.infer": ({ world, args }) => {
    const { checkouts, path, after } = args as unknown as ReadTypes["file.infer"][0];
    if (!path || path === "." || path.startsWith("/") || path.startsWith("~/") || cleanAbs(`/${path}`) !== `/${path}` || path.split("/").includes("..")) {
      throw pageReadRefused("path is not the plain relative path of a file");
    }
    const { start } = cursor(after);
    checkCheckouts(checkouts);
    let named: SearchSource[];
    try {
      named = checkouts.map((c) => sourceAt(world, c));
    } catch {
      named = checkouts.slice(0, 1).map((c) => sourceAt(world, c));
    }
    const files = disk(world);
    const matches: { projectId: string; checkout: string; path: string; ignored: boolean }[] = [];
    for (const [i, src] of resolveSources(world.projects, named).entries()) {
      if (i === 1 && matches.length) break;
      for (const f of sourceEntries(src, includes(world))) {
        const abs = `${src.checkout}/${f.path}`;
        if (f.isDir || (f.path !== path && !f.path.endsWith(`/${path}`)) || hidden(abs) || probe(files, abs) !== "viewable") continue;
        matches.push({ projectId: src.project.id, checkout: src.checkout, path: f.path, ignored: f.ignored });
      }
    }
    const next = (at: number) => afterItem(at, matches[at - 1]?.checkout ?? "", matches[at - 1]?.path ?? "");
    if (start && next(start) !== after) throw moved();
    const more = matches.length > start + 50;
    return { items: matches.slice(start, start + 50), more, ...(more && { next: next(start + 50) }) };
  },
  "file.directories": ({ world, args }) => {
    const { prefix } = args as unknown as ReadTypes["file.directories"][0];
    if (/^(?:\/|~\/)/.test(prefix)) checkPageRead(resolveReadPath("", prefix.slice(0, prefix.lastIndexOf("/") + 1)));
    const { entries, completion, truncated } = listDirectories(prefix, new Set([...world.projects.values()].flatMap((p) => [p.path, ...p.worktrees.map((w) => w.path)])), hidden);
    return { items: (entries ?? []).map(({ isGit, ...e }) => ({ ...e, git: isGit })), more: truncated ?? false, completion: completion ?? "" };
  },
  "file.ignored": ({ world, args }) => {
    const { project: projectId, text = "", limit } = args as unknown as ReadTypes["file.ignored"][0];
    if (!projectId) throw pageReadRefused("expected a project's id");
    const most = limited(limit, 20, 100);
    const project = world.projects.get(projectId);
    if (!project) throw new ConnectError(`project ${projectId} not found`, Code.NotFound);
    if (project.git === false) throw pageReadFailed("the project's folder is not a Git repository", "not-found");
    const { suggestions, truncated, ...rest } = suggestIncludeIgnored(projectId, true, [...includes(world), ...(project.includeIgnored ?? [])], text, most, (rel) => hidden(`${project.path}/${rel}`));
    return { items: suggestions.map(({ isDir, ...e }) => ({ ...e, dir: isDir })), more: truncated, ...rest };
  },
  "checkout.skills": ({ world, args }) => {
    const { checkouts = [], user = false } = args as unknown as ReadTypes["checkout.skills"][0];
    if (!checkouts.length && !user) throw pageReadRefused("expected checkouts or user");
    checkCheckouts(checkouts, 0);
    const of = checkouts.flatMap((path) => {
      try {
        const src = sourceAt(world, path);
        return listSkills(world.projects, [src], false).map((s) => ({ ...s, checkout: src.path }));
      } catch { return []; } // one that is gone
    });
    const users = user ? listSkills(world.projects, [], true).filter((s) => s.scope === SkillScope.USER) : [];
    return { items: [...of, ...users].filter((s) => !hidden(s.path ?? "")) };
  },
};

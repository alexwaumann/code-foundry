/**
 * What a page draws its target with, started as the document does: the part that draws it, and
 * for code the language of the file its tab is at. A fresh page's web view has neither, and the
 * reads that bring the text take about as long as they do to load. A diff of several files starts
 * with the language of the one the tab names; the others come with their files.
 *
 * - A file: `Markdown` for a Markdown file, which the file view shows rendered; `Code` for another.
 * - A diff, of a checkout or a pull request (a page with a location and no file): `Diff`.
 * - A pull request: `Markdown`, for its description and its comments.
 *
 * The language comes after the part: that waits for the highlighter, which would otherwise be
 * made with the language in it, and so wait for the language as well. The text does not.
 */
import { client } from "./client";
import { codeBody, diffBody, markdownBody } from "./parts";
import type { Snapshot, ViewContext } from "./view";

const MARKDOWN = /\.(?:md|markdown|mdx)$/i;

let started = false;

function start(snapshot: Snapshot | null): void {
  if (started || !snapshot) return;
  started = true;
  // A page of a file scope has the file in its model. Only pages with a role have a location, and
  // without a file that is the diff's: the file it is at, if any.
  // Only a start, which must never stop a page: one whose host sends no model (a test's) starts nothing.
  const { path: file, number } = (snapshot.model as Partial<ViewContext> | undefined) ?? {};
  if (file !== undefined && MARKDOWN.test(file)) void markdownBody.load().catch(() => undefined);
  else if (file !== undefined || snapshot.location !== undefined) {
    const at = file ?? (snapshot.location as { path?: unknown } | null)?.path;
    const body = file === undefined ? diffBody.load() : codeBody.load();
    void body.then(async () => {
      if (typeof at !== "string") return;
      const { loadLanguageOf } = await import("./code/language");
      await loadLanguageOf(at);
    }).catch(() => undefined);
  } else if (number !== undefined) void markdownBody.load().catch(() => undefined);
}

/** Once, with the first snapshot the page has. */
export function startEarly(): void {
  start(client.getSnapshot());
  if (started) return;
  const stop = client.subscribe((snapshot) => {
    start(snapshot);
    stop();
  });
}

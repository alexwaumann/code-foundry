import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { afterEach, expect, it } from "vitest";
import type { OpenPageRequest, OpenPageResponseSchema } from "@/gen/codefoundry/v1/page_pb";
import { SurfaceUpdateSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { DaemonConnection } from "./endpoint";
import { WINDOW } from "./reads";
import { forgetPackages, heldPackage, packageFiles, rememberPackage, resetPackages } from "./packageFiles";
import { toSurfaceUpdateView, watchSurface } from "./plugin";

afterEach(resetPackages);

const bytes = (s: string) => new TextEncoder().encode(s);
const files = { "ui/index.html": { mime: "text/html", data: bytes("<p>one</p>") }, "lib/app.js": { mime: "text/javascript", data: bytes("x") } };

function view(session: string, withFiles: boolean) {
  return toSurfaceUpdateView(create(SurfaceUpdateSchema, { update: { case: "view", value: {
    instance: "prs/detail/pr:o/r#1", version: 2n, pageJson: JSON.stringify({ key: "detail", title: "Review" }), preferencesId: "b",
    frontend: { entry: "ui/index.html", packageSession: session, contextJson: "{}", files: withFiles ? files : {} },
  } } }), undefined, "prs");
}

it("keeps one copy of a package, which every page of it shares, and the newest two sessions of a plugin", () => {
  const one = rememberPackage("prs", "s1", files);
  expect(one.htmls).toEqual({ "ui/index.html": "<p>one</p>" });
  expect(one.assets).toEqual({ "lib/app.js": { mime: "text/javascript", data: "eA==" } });
  expect(rememberPackage("prs", "s1", files)).toBe(one);
  rememberPackage("prs", "s2", files);
  rememberPackage("prs", "s3", files);
  expect([packageFiles("s1"), heldPackage("prs")]).toEqual([undefined, "s3"]);
  forgetPackages("prs");
  expect([packageFiles("s3"), heldPackage("prs")]).toEqual([undefined, ""]);
});

it("draws a view that came without files from the package the window holds, and none it does not hold", () => {
  const first = view("s1", true);
  const again = view("s1", false);
  if (first?.kind !== "view" || again?.kind !== "view") throw new Error("no view");
  expect(again.page?.html).toBe("<p>one</p>");
  expect(again.page?.bundle?.assets).toBe(first.page?.bundle?.assets);
  const other = view("s9", false);
  expect(other?.kind === "view" && other.page).toBeNull();
});

/** A daemon whose PageService.Open runs `opens`' next for each open; `asked` has the package each open held. */
function daemonOf(opens: (() => MessageInitShape<typeof OpenPageResponseSchema>[])[]) {
  const asked: string[] = [];
  const signals: AbortSignal[] = [];
  const conn = {
    client: () => Promise.resolve({
      // As Connect's: an iterable with no return, which only its signal ends.
      open: (req: OpenPageRequest, options: { signal: AbortSignal }) => {
        asked.push(req.page.case === "plugin" ? req.page.value.heldPackage : "?");
        signals.push(options.signal);
        const sent = opens[asked.length - 1]?.() ?? [];
        let i = 0;
        return { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve(i < sent.length ? { done: false, value: sent[i++] } : { done: true, value: undefined }) }) };
      },
    }),
  } as unknown as DaemonConnection;
  return { conn, asked, signals };
}

const viewOf = (session: string, withFiles: boolean): MessageInitShape<typeof OpenPageResponseSchema> => ({ update: { case: "plugin", value: { update: { case: "view", value: {
  instance: "prs/detail/pr:o/r#1", version: 2n, pageJson: JSON.stringify({ key: "detail", title: "Review" }), preferencesId: "b",
  frontend: { entry: "ui/index.html", packageSession: session, contextJson: "{}", files: withFiles ? files : {} },
} } } } });

async function pagesOf(conn: DaemonConnection) {
  const out: (string | undefined)[] = [];
  for await (const u of watchSurface({ plugin: "prs", surface: "detail", context: WINDOW }, AbortSignal.timeout(1000), conn)) {
    if (typeof u === "object" && u.kind === "view") out.push(u.page?.html);
  }
  return out;
}

it("names the package it holds when it opens a view, and draws it from there", async () => {
  rememberPackage("prs", "s1", files);
  const { conn, asked } = daemonOf([() => [viewOf("s1", false)]]);
  expect(await pagesOf(conn)).toEqual(["<p>one</p>"]);
  expect(asked).toEqual(["s1"]);
});

it("opens the view again, holding nothing, when the files it said it held went in between", async () => {
  rememberPackage("prs", "s1", files);
  const { conn, asked, signals } = daemonOf([
    () => {
      forgetPackages("prs"); // the plugin went down while the view was on its way
      return [viewOf("s1", false), viewOf("s1", false)];
    },
    () => {
      // The first open has ended at the daemon by now: the surface is not held twice.
      expect(signals[0]?.aborted).toBe(true);
      return [viewOf("s1", true)];
    },
  ]);
  expect(await pagesOf(conn)).toEqual(["<p>one</p>"]);
  expect(asked).toEqual(["s1", ""]);
});

import { fromBinary } from "@bufbuild/protobuf";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { InvokeCommandRequestSchema } from "../src/gen/codefoundry/v1/command_pb";
import { devPlugin } from "./devPlugin";
import { CF, mockPost, resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";
import { routeStream } from "./streams";

/**
 * What a page's code finds on the page right after it awaited an action: what the action changed,
 * drawn by React from the page's own watches. The whole app, with both streams, for a plugin's page
 * and an HTML file's; which reads an action waits for, and for how long, is
 * internal/store/plugin/page_settle_test.go's.
 */

/** Draws a thread's name from three watches, and after a rename notes what each shows without giving React any time. */
const component = (rename: string) => `
  function Kept({ id, name, args, select, pick }) {
    const [result, setResult] = useState();
    useEffect(() => watch(name, args, setResult, { select }), []);
    return h("p", { id }, result?.ok ? pick(result.data) : "");
  }
  function App() {
    const [names, setNames] = useState([]);
    const click = async () => {
      const name = "Name " + (names.length + 1);
      const { error } = await ${rename};
      const shown = [...document.querySelectorAll("p")].map((p) => p.textContent);
      setNames([...names, shown.every((text) => text === name) ? name : (error ?? name) + " but " + shown.join(", ")]);
    };
    return h("main", null,
      ...rows(),
      h(Kept, { id: "kept", name: "thread.list", args: {}, select: ["items.id", "items.name"], pick: (d) => d.items.find((t) => t.id === "s-1")?.name }),
      h(Kept, { id: "list", name: "thread.list", args: { thread: ["s-1"] }, select: ["items.name"], pick: (d) => d.items[0].name }),
      h("button", { onClick: click }, "Rename"), h("output", null, names.join("; ")));
  }
  createRoot(document.getElementById("root")).render(h(App));`;

const PLUGIN = `<!doctype html><div id="root"></div><script type="module">
  import { createElement as h, useEffect, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { useResource, view } from "@cf/view";
  const watch = view.watch;
  const Resource = () => h("p", { id: "resource" }, useResource("thread.list", { thread: ["s-1"] }, { select: ["items.name", "items.status"] }).data?.items[0]?.name);
  const rows = () => [h(Resource, { key: "resource" })];
  ${component(`view.invoke("thread.rename", { name })`)}
</script>`;

const FILE = `<!doctype html><script src="/cf/v1/bridge.js"></script><script src="/cf/v1/jsx.js"></script><div id="root"></div><script type="text/tsx">
  import { createElement as h, useEffect, useState } from "react";
  import { createRoot } from "react-dom/client";
  await cf.ready;
  const watch = cf.watch, rows = () => [];
  ${component(`cf.invoke("thread.rename", { thread: "s-1", name })`)}
</script>`;

/** Thread s-1's tab, and the page's shown beside it in one pane. */
async function openPage(page: Page, kind: string, params: Record<string, string>) {
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind, thread: "s-1", title: "Page", params }], "t-page"));
  await openShellApp(page);
}

/**
 * Lets the values of the page's watches come last of all: once it is called, the stream is held
 * until what tells the window how far they must be has gone to it, so after the action's own reply.
 * For a plugin's page, whose acts go through PluginService.CallFrontend, that is the daemon's answer
 * about them (DataService/Settle). An HTML file's act is CommandService/Invoke with the gesture, and
 * its reply brings the number itself: then the page asks no Settle (`settles` stays 0).
 */
async function valuesLast(page: Page, after: "settle" | "act") {
  let held: (() => void)[] | undefined;
  const release = () => {
    for (const send of held ?? []) send();
    held = undefined;
  };
  const asked = { settles: 0 };
  await routeStream(page, "DataService/Watch", (stream) => {
    stream.pass((_message, send) => {
      if (held) held.push(send);
      else send();
    });
  });
  await page.route(/\.DataService\/Settle$/, async (route) => {
    asked.settles++;
    await route.fulfill({ response: await route.fetch() });
    if (after === "settle") release();
  });
  if (after === "act") {
    await page.route(/\.CommandService\/Invoke$/, async (route) => {
      const body = route.request().postDataBuffer();
      if (!body || !fromBinary(InvokeCommandRequestSchema, body).gesture) return route.continue();
      await route.fulfill({ response: await route.fetch() });
      release();
    });
  }
  return { hold: () => { held = []; }, asked };
}

async function renames(shown: FrameLocator, hold: () => void) {
  await expect(shown.locator("#list")).not.toBeEmpty();
  const done: string[] = [];
  for (let n = 1; n <= 3; n++) {
    hold();
    await shown.getByRole("button", { name: "Rename" }).click();
    done.push(`Name ${String(n)}`);
    await expect(shown.locator("output")).toHaveText(done.join("; "));
  }
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("a plugin's page has drawn what its action changed once the action resolves", async ({ page }) => {
  await nativePages(page);
  await devPlugin("/Users/dev/src/renamer", {
    "ui/index.html": PLUGIN,
    "plugin.json": JSON.stringify({ name: "renamer", displayName: "Renamer", version: "0.1.0", protocol: 2, surfaces: [{ id: "name", title: "Name", scope: "thread", entry: "ui/index.html" }] }),
  });
  // Settle until PR 10 puts a plugin page's acts on Command.Invoke.
  const { hold } = await valuesLast(page, "settle");
  await openPage(page, "plugin.renamer.name", {});
  await renames(page.frameLocator('[data-testid="native-page"]'), hold);
});

test("a trusted HTML file has drawn what its action changed once the action resolves", async ({ page }) => {
  const path = "/Users/dev/notes/rename.html";
  await mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(FILE)}`);
  const { hold, asked } = await valuesLast(page, "act");
  await openPage(page, "file", { project: "repo-cf", base: CF, path });
  await page.getByTestId("page-trust").click();
  await page.getByRole("button", { name: "Trust page", exact: true }).click();
  await renames(page.frameLocator('[data-testid="file-html-frame"]'), hold);
  expect(asked.settles).toBe(0);
});

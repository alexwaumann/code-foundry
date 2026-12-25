/**
 * The pages that the mock's plugins with a backend publish, and one open surface of any
 * plugin. hello's and minimal's are the examples' own files (plugins/examples) with the model,
 * actions and requests that their Go backends give them; every other plugin's page says who it
 * is. The plugins themselves and PluginService's store are mock/pluginStore.ts; a package
 * without a backend is mock/pluginPages.ts.
 */
import { readFileSync } from "node:fs";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { PluginState, SurfacePhase, type SurfaceUpdateSchema, type SurfaceViewSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { Hub } from "./hub";
import { goQuote } from "./invoke";
import { operationsOf } from "./pluginPages";

export type SurfaceUpdateInit = MessageInitShape<typeof SurfaceUpdateSchema>;
type ViewInit = MessageInitShape<typeof SurfaceViewSchema>;

/** The hello plugin's own thread and terminal in the default world (mock/world.ts seeds them; the demo opens them in tabs). */
export const HELLO_THREAD = "s-hello-assistant";
export const HELLO_TERMINAL = "t-hello-clock";

/** pluginsdk.Page, as the daemon sends it (SurfaceView.page_json). */
export interface MockPage {
  key: string;
  title: string;
  summary?: string;
  model?: unknown;
  actions?: { name: string; label: string }[];
  requests?: { name: string }[];
}

/** What a backend can do through its host. */
export interface PageHost {
  pin: (threadId: string, on: boolean) => void;
  send: (threadId: string, text: string) => void;
  invoke: (name: string, args: Record<string, string>, ctx: UiContext | undefined) => Promise<void>;
  /** hello's clock terminal, started when it is not running. */
  clock: () => string;
}

/** A backend's surface (pluginsdk.Surface): its page now, its actions and its requests. A thrown Error is its refusal. */
interface Backend {
  files: NonNullable<ViewInit["pageAssets"]>;
  page: (i: SurfaceInstance) => MockPage;
  act?: Record<string, (i: SurfaceInstance, host: PageHost, ctx: UiContext | undefined) => void | Promise<void>>;
  requests?: Record<string, (i: SurfaceInstance, host: PageHost, input: Record<string, unknown>, ctx: UiContext | undefined) => unknown>;
}

const MIME: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css" };

/** Spelled out, not built from the name: the check reads here which files the frontend needs. */
const EXAMPLE_UI = { hello: "../../../plugins/examples/hello/ui/", minimal: "../../../plugins/examples/minimal/ui/" };

/** An example's page with the files beside it. */
function example(name: keyof typeof EXAMPLE_UI, entry: string, ...files: string[]): Backend["files"] {
  const read = (f: string) => readFileSync(new URL(EXAMPLE_UI[name] + f, import.meta.url));
  return { entry: `ui/${entry}`, files: Object.fromEntries([entry, ...files].map((f) => [`ui/${f}`, { mime: MIME[f.split(".").pop() ?? ""] ?? "", data: read(f) }])) };
}

/** hello's note(): a page of one sentence. */
function note(title: string, text: string): Backend {
  return { files: example("hello", "note.html", "style.css"), page: () => ({ key: "note", title, summary: text, model: { title, text } }) };
}

const BACKENDS: Record<string, Backend> = {
  // plugins/examples/hello/page.go
  "hello/demo": {
    files: example("hello", "index.html", "app.js", "style.css"),
    page: (i) => ({
      key: "demo",
      title: "Hello Demo",
      summary: `Clicked ${String(i.count)} times`,
      model: { thread: i.threadId, clicks: i.count },
      actions: [
        { name: "click", label: "Click me" },
        { name: "pin", label: "Pin to this thread" },
        { name: "unpin", label: "Unpin" },
        { name: "open-assistant", label: "Open the assistant" },
        { name: "open-clock", label: "Open the clock" },
      ],
      requests: [{ name: "ask-assistant" }],
    }),
    act: {
      click: (i) => {
        i.count++;
        i.render();
      },
      pin: (i, host) => {
        host.pin(i.threadId, true);
      },
      unpin: (i, host) => {
        host.pin(i.threadId, false);
      },
      "open-assistant": (_i, host, ctx) => host.invoke("thread.open", { thread: HELLO_THREAD, focus: "true" }, ctx),
      "open-clock": (_i, host, ctx) => host.invoke("terminal.open", { terminal: host.clock(), focus: "true" }, ctx),
    },
    requests: {
      "ask-assistant": (_i, host, input) => {
        const text = typeof input.text === "string" ? input.text : "";
        if (!text.trim()) throw new Error("write a message first");
        host.send(HELLO_THREAD, text);
        return { assistant: "Hello assistant" };
      },
    },
  },
  "hello/pinned": note("Hello Pinned", "The demo's Pin button set the fact hello.pinned on this thread, which this surface's when clause reads."),
  "hello/checks": note("Actions Checks", "This pull request has a GitHub Actions check, which this surface's when clause asks for."),
  // plugins/examples/minimal/main.go
  "minimal/status": {
    files: example("minimal", "index.html", "app.js", "style.css"),
    page: (i) => ({
      key: "status",
      title: "Minimal",
      summary: `Count is ${String(i.count)}`,
      model: { opened: new Date(i.openedAt).toISOString(), count: i.count },
      actions: [{ name: "count", label: "Count" }, ...(i.count > 0 ? [{ name: "reset", label: "Reset" }] : [])],
      requests: [{ name: "set-count" }],
    }),
    act: {
      count: (i) => {
        i.count++;
        i.render();
      },
      reset: (i) => {
        i.count = 0;
        i.render();
      },
    },
    requests: {
      "set-count": (i, _host, input) => {
        const n = input.count;
        if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 999999) throw new Error("enter a count from 0 to 999999");
        const previous = i.count;
        i.count = n;
        i.render();
        return { previous };
      },
    },
  },
};

/** The page of a plugin whose backend the mock does not know: its surface's title over its name and version. */
const PLAIN = {
  entry: "ui/index.html",
  files: {
    "ui/index.html": {
      mime: "text/html",
      data: new TextEncoder().encode(
        `<!doctype html>\n<title>Plugin</title>\n<h1></h1>\n<p></p>\n<script type="module">\n  cfView.subscribe(({ model }) => {\n    document.querySelector("h1").textContent = model.title\n    document.querySelector("p").textContent = model.plugin\n  })\n</script>\n`,
      ),
    },
  },
};

/** The backend of a surface `<plugin>/<id>`. */
export function backendOf(p: { name: string; displayName: string; version: string }, s: { id: string; title: string }): Backend {
  const plugin = `${p.displayName} ${p.version}`;
  return BACKENDS[`${p.name}/${s.id}`] ?? { files: PLAIN, page: () => ({ key: s.id, title: s.title, summary: plugin, model: { title: s.title, plugin } }) };
}

/** One open surface: its page, the version it is at and who watches it (surface.go's instance). */
export class SurfaceInstance {
  version = 0;
  page: MockPage | null = null;
  /** The page's document and what it may do: a backend's files, or a package's own (mock/pluginPages.ts). */
  extras: Pick<ViewInit, "frontend" | "pageAssets" | "preferencesId"> = {};
  backend: Backend | null = null;
  phase = SurfacePhase.OPENING;
  message = "";
  /** What the page on screen did not catch (PluginService.ReportPageErrors). */
  pageErrors: { message: string; failed: boolean; count: number }[] = [];
  /** hello's clicks, minimal's count. */
  count = 0;
  openedAt = 0;
  readonly hub = new Hub<SurfaceUpdateInit>();

  constructor(
    readonly key: string,
    readonly threadId: string,
    /** The file of a File tab's instance (UiContext.Path), whose operations its page has. */
    readonly path = "",
  ) {}

  state(pluginState: PluginState): SurfaceUpdateInit {
    return { update: { case: "state", value: { instance: this.key, phase: this.phase, message: this.message, pluginState, pageErrors: this.pageErrors } } };
  }

  viewUpdate(): SurfaceUpdateInit | null {
    if (!this.page) return null;
    return { update: { case: "view", value: { instance: this.key, version: BigInt(this.version), pageJson: JSON.stringify(this.page), ...this.extras } } };
  }

  /** surface/open: a backend starts from nothing and publishes its first page. */
  open(b: Backend): void {
    this.backend = b;
    this.count = 0;
    this.openedAt = Date.now();
    this.pageErrors = [];
    this.extras = { pageAssets: { ...b.files, ...operationsOf(this.threadId, this.path) }, preferencesId: `page:${this.key}` };
    this.render();
  }

  /** The backend's page as it is now (Host.UpdatePage). */
  render(): void {
    if (this.backend) this.show(this.backend.page(this));
  }

  show(page: MockPage): void {
    this.page = page;
    this.version++;
    this.phase = SurfacePhase.LIVE;
    this.message = "";
    const u = this.viewUpdate();
    if (u) this.hub.publish(u);
  }

  async act(key: string, host: PageHost, ctx: UiContext | undefined): Promise<void> {
    const run = this.backend?.act?.[key];
    if (!run) throw new Error(`unknown action ${goQuote(key)}`);
    await run(this, host, ctx);
  }

  request(name: string, host: PageHost, input: Record<string, unknown>, ctx: UiContext | undefined): unknown {
    const run = this.backend?.requests?.[name];
    if (!run) throw new Error(`unknown request ${goQuote(name)}`);
    return run(this, host, input, ctx);
  }

  close(): void {
    this.hub.endAll();
  }
}

// @vitest-environment node
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pageViewServer } from "./pageViewServer";

/** The dev server's half of a page in a plain browser: who may store a document, and what each answer lets a page read. */

type Handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
let server: Server;
let base = "";
const key = "0123456789abcdef0123456789abcdef";

beforeAll(async () => {
  let handler: Handler | undefined;
  const plugin = pageViewServer() as unknown as { configureServer: (s: { middlewares: { use: (h: Handler) => void } }) => void };
  plugin.configureServer({ middlewares: { use: (h) => { handler = h; } } });
  server = createServer((req, res) => { handler?.(req, res, () => { res.writeHead(418).end(); }); });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(() => { server.close(); });

const put = (k: string, origin: string, files: object = {}) => fetch(`${base}/__cf-pages/${k}`, {
  method: "PUT", headers: { Origin: origin }, body: JSON.stringify({ document: "<p>secret 42</p>", files }),
});
const js = { mime: "text/javascript", data: Buffer.from('import "cf-sdk://v1/react.js";').toString("base64") };

describe("the dev server's page documents", () => {
  it("are stored only by the shell itself, never by a page, another site or twice", async () => {
    expect((await put(key, "null")).status).toBe(403);
    expect((await put(key, "http://elsewhere.test")).status).toBe(403);
    expect((await put("not-a-key", base)).status).toBe(404);
    expect((await put(key, base, { "ui/app.js": js, "plugin.json": js })).status).toBe(201);
    expect((await put(key, base)).status).toBe(409);
  });

  it("serve the document opaque, with no referrer and no CORS, so no page can read it", async () => {
    const res = await fetch(`${base}/__cf-pages/${key}/document`);
    expect(await res.text()).toBe("<p>secret 42</p>");
    expect(res.headers.get("content-security-policy")).toBe("sandbox allow-scripts");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("serve the package's ui folder only, with the page library at its own address", async () => {
    const res = await fetch(`${base}/__cf-pages/${key}/files/ui/app.js`);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.text()).toBe(`import "${base}/__cf-pages/sdk/v1/react.js";`);
    expect((await fetch(`${base}/__cf-pages/${key}/files/plugin.json`)).status).toBe(404);
    expect((await fetch(`${base}/__cf-pages/${key}/files/ui/../plugin.json`)).status).toBe(404);
    expect((await fetch(`${base}/__cf-pages/sdk/v1/react.js`)).headers.get("content-type")).toMatch(/javascript/);
  });

  it("give a page what the daemon gives one of the page library: ui.css after the theme's base, and no more", async () => {
    const css = await (await fetch(`${base}/__cf-pages/sdk/v1/ui.css`)).text();
    const frame = readFileSync(new URL("../../../internal/theme/frame.css", import.meta.url), "utf8");
    expect(css.startsWith(frame)).toBe(true);
    expect(css).toContain("--cf-page-canvas: transparent");
    expect(css.length).toBeGreaterThan(frame.length + 1000);
    expect((await fetch(`${base}/__cf-pages/sdk/v1/view.js`)).status).toBe(200);
    expect((await fetch(`${base}/__cf-pages/sdk/v1/jsx.js`)).status).toBe(404);
    expect((await fetch(`${base}/__cf-pages/sdk/v1/tailwind.js`)).status).toBe(404);
  });

  it("forget a document once the shell closes it, and only the shell", async () => {
    expect((await fetch(`${base}/__cf-pages/${key}`, { method: "DELETE", headers: { Origin: "null" } })).status).toBe(403);
    expect((await fetch(`${base}/__cf-pages/${key}`, { method: "DELETE", headers: { Origin: base } })).status).toBe(204);
    expect((await fetch(`${base}/__cf-pages/${key}/document`)).status).toBe(404);
  });

  it("leave every other address to the dev server", async () => {
    expect((await fetch(`${base}/src/main.tsx`)).status).toBe(418);
  });
});

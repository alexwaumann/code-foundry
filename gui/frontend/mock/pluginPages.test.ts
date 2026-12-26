// @vitest-environment node
import { expect, it } from "vitest";
import { pageView } from "./pluginPages";

const bytes = (s: string) => new TextEncoder().encode(s);

it("sends a page's whole ui folder, typed as the daemon types it, and nothing beside it", () => {
  const view = pageView("ui/index.html", { threadId: "s-1" }, "session", {
    "plugin.json": bytes("{}"),
    "ui/index.html": bytes('<script type="module" src="./app.js"></script>'),
    "ui/app.js": bytes('import "./lib/more.js";'),
    "ui/lib/more.js": bytes("export {};"),
    "ui/vendor/pdf.min.mjs": bytes("export {};"),
    "ui/style.css": bytes("body {}"),
    "ui/logo.svg": bytes("<svg/>"),
    "ui/.DS_Store": bytes(""),
    "ui/notes.txt": bytes("no"),
    "src/app.ts": bytes("no"),
  });
  const files = Object.fromEntries(Object.entries(view.frontend?.files ?? {}).map(([path, f]) => [path, f.mime]));
  expect(files).toEqual({
    "ui/index.html": "text/html",
    "ui/app.js": "text/javascript",
    "ui/lib/more.js": "text/javascript",
    "ui/vendor/pdf.min.mjs": "text/javascript",
    "ui/style.css": "text/css",
    "ui/logo.svg": "image/svg+xml",
  });
  expect(view.frontend).toMatchObject({ entry: "ui/index.html", packageSession: "session", contextJson: '{"threadId":"s-1"}' });
});

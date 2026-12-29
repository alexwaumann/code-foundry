// node docs/sketches/forge/build.mjs  (after bun install --cwd gui/frontend --frozen-lockfile)
// Resolve every package from the application. The result opens at file: with no server.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const here = import.meta.dirname;
const root = resolve(here, "../../..");
const app = resolve(root, "gui/frontend");
const require = createRequire(app + "/package.json");
const { build } = await import(require.resolve("vite"));
const { default: tailwind } = await import(require.resolve("@tailwindcss/vite"));
const { default: react } = await import(require.resolve("@vitejs/plugin-react"));
const catalog = JSON.parse(await readFile(app + "/src/themes/catalog.json", "utf8"));

// The preview uses the real components. Stand in for their daemon-facing dependencies at
// the boundary so no host, worker, RPC client or credential is needed in the output.
const adapters = [
  "@/stores/settings",
  "@/stores/threads",
  "@/stores/ui",
  "@/stores/openThread",
  "@/stores/subagentActions",
  "@/stores/thread",
  "@/ember/stores/ember",
  "@/ember/stores/emberPanel",
  "@/ember/surfaces/emberTarget",
  "@/shell/paneContext",
  "@/api/stream",
];
const result = await build({
  root: app,
  configFile: false,
  publicDir: false,
  logLevel: "warn",
  resolve: {
    alias: [
      ...adapters.map((find) => ({ find: new RegExp("^" + find + "$"), replacement: here + "/adapter.tsx" })),
      { find: "@", replacement: app + "/src" },
    ],
    dedupe: ["react", "react-dom", "lucide-react", "zustand", "@tiptap/react"],
  },
  plugins: [
    {
      name: "forge-sketch",
      enforce: "pre",
      resolveId(id, importer) {
        if (id === "./TagView" && importer?.endsWith("/compose/tagNode.ts")) return here + "/adapter.tsx";
      },
      transform(code, id) {
        if (id.endsWith("/src/themes/catalog.json")) {
          return JSON.stringify(catalog.filter((t) => t.id === "github-dark" || t.id === "github-light"));
        }
        if (id.endsWith("/src/index.css")) {
          // No terminal in the sketch. Limit utility generation to the components on screen.
          return (
            code.replace(/@font-face\s*\{[^}]+\}/g, "").replace('@import "tailwindcss";', '@import "tailwindcss" source(none);') +
            '\n@source "./components/ui";\n@source "./components/compose/PromptEditor.tsx";' +
            '\n@source "./components/window/PaneHeader.tsx";\n@source "./components/status/StatusCircle.tsx";' +
            '\n@source "./ember/components/EmberSparks.tsx";\n@source "./ember/components/EmberRow.tsx";\n@source "./components/thread/WorkerCard.tsx";\n@source "./lib/statusLine.ts";\n@source "./lib/statusRegistry.ts";' +
            '\n@source "../../../docs/sketches/forge/*.tsx";'
          );
        }
      },
    },
    react(),
    tailwind(),
  ],
  build: {
    target: "es2022",
    write: false,
    cssCodeSplit: false,
    rolldownOptions: {
      input: here + "/main.tsx",
      output: { format: "iife", codeSplitting: false },
    },
  },
});
const chunks = result.output;
const js = chunks.find((f) => f.type === "chunk");
const sheet = chunks.find((f) => f.fileName.endsWith(".css"));
if (!js || !sheet || chunks.length !== 2) throw new Error("Unexpected assets in sketch: " + chunks.map((c) => c.fileName));
if (Object.keys(js.modules).some((id) => /\/src\/(?:gen|stores)\//.test(id)))
  throw new Error("A live application store entered the sketch");
const source = await readFile(here + "/DESIGN.md", "utf8");
const html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Forge · Code Foundry</title><style id="styles">${sheet.source}</style></head>
<body><div id="root"></div>
<script type="application/json" id="reference">${JSON.stringify(source).replaceAll("<", "\\u003c")}</script>
<script type="application/json" id="snapshot">null</script>
<script id="bundle">${js.code.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
await mkdir(root + "/dist", { recursive: true });
await writeFile(root + "/dist/forge.html", html);
console.log("Built dist/forge.html (" + Math.round(html.length / 1024) + " KiB)");

import { pageClient } from "./pageCalls";

// Resolve host modules inside the dedicated view. The SDK is lazy and its
// stylesheet is opt-in. It shares no origin or module instance with Wails.
const sdk = {
  react: "cf-sdk://v1/react.js",
  "react-dom": "cf-sdk://v1/react-dom.js",
  "react-dom/client": "cf-sdk://v1/react-dom-client.js",
  "react/jsx-runtime": "cf-sdk://v1/jsx-runtime.js",
  "@cf/ui": "cf-sdk://v1/ui.js",
  "@cf/icons": "cf-sdk://v1/icons.js",
  "@cf/view": "cf-sdk://v1/view.js",
};
const imports = JSON.stringify({ imports: sdk });

/** The library's modules that a page imports by name (spareDocument.ts loads them ahead). */
export const sdkModules: readonly string[] = Object.values(sdk);

// Page code may use the whole network, so a remote script gets what page code has. The
// main document's origin, its private port and the ban on frames, plugins and forms stay.
const web = "http: https:";
const sockets = "ws: wss:";

/** `outdated`: lib/outdatedPage.ts. */
export function documentSource(html: string, { entry, artifact, outdated }: { entry?: string | undefined; artifact?: never; outdated?: never } | { artifact: true; outdated?: boolean; entry?: never } = {}) {
  const pkg = entry ? " cf-package:" : "";
  const base = entry ? new URL(".", new URL(entry, "cf-package://bundle/")).href : "";
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' cf-sdk:${pkg} ${web}; style-src 'unsafe-inline' cf-sdk:${pkg} ${web}; img-src data: blob:${pkg} ${web}; font-src data: cf-sdk:${pkg} ${web}; media-src data: blob: ${web}; connect-src ${web} ${sockets}; base-uri ${base ? "cf-package:" : "'none'"}; form-action 'none'">
${base ? `<base href="${base}">` : ""}<script type="importmap">${imports}</script><script${artifact ? " data-artifact" : ""}${outdated ? " data-outdated" : ""}>${pageClient}</script>${html}`;
}

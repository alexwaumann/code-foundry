import client from "./pageClient.js?raw";

// Resolve host modules inside the dedicated view. The SDK is lazy and its
// stylesheet is opt-in. It shares no origin or module instance with Wails.
const imports = JSON.stringify({ imports: {
  react: "cf-sdk://v1/react.js",
  "react-dom": "cf-sdk://v1/react-dom.js",
  "react-dom/client": "cf-sdk://v1/react-dom-client.js",
  "react/jsx-runtime": "cf-sdk://v1/jsx-runtime.js",
  "@cf/ui": "cf-sdk://v1/ui.js",
  "@cf/icons": "cf-sdk://v1/icons.js",
  "@cf/view": "cf-sdk://v1/view.js",
} });

export function documentSource(html: string, { entry, artifact }: { entry?: string | undefined; artifact?: never } | { artifact: true; entry?: never } = {}) {
  const pkg = entry ? " cf-package:" : "";
  const base = entry ? new URL(".", new URL(entry, "cf-package://bundle/")).href : "";
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' cf-sdk:${pkg}; style-src 'unsafe-inline' cf-sdk:${pkg}; img-src data: blob:${pkg}; font-src data:${pkg}; base-uri ${base ? "cf-package:" : "'none'"}; form-action 'none'">
${base ? `<base href="${base}">` : ""}<script type="importmap">${imports}</script><script${artifact ? " data-artifact" : ""}>${client}</script>${html}`;
}

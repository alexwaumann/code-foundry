// Inside the private tour mock only. Serve a real, self-contained frontend
// package through a plugin's view (PageService.Open), the same way the daemon serves the app.
import { readFileSync } from "node:fs";
import { manifest } from "./mock/pluginManifests.ts";

export function installPlugin(store) {
  const pkg = manifest({ exec: [], ...JSON.parse(readFileSync("./csv-diff/plugin.json", "utf8")) });
  const { title, entry } = pkg.surfaces[0];
  const data = readFileSync("./csv-diff/" + entry);
  const path = "/Users/dev/code-foundry-plugin-" + pkg.name;
  store.place(pkg, path, { kind:"path", source:path, version:pkg.version, installedAt:new Date() });
  store.setState(pkg.name, "running");
  const watch = store.watch.bind(store);
  store.watch = async function* (ref, signal) {
    for await (const item of watch(ref, signal)) {
      if (ref.plugin === pkg.name && item.update?.case === "view") {
        const value = item.update.value;
        value.viewJson = JSON.stringify({ header:{ title }, nodes:[] });
        value.frontend = { entry, files:{ [entry]:{ mime:"text/html", data } }, contextJson:"{}" };
      }
      yield item;
    }
  };
}

// WebKit in the browser lacks AppKit's second WKWebView. Mount the app's
// actual sandboxed document in the slot it reserved for the native view.
// This package has no external assets, grants or host calls.
export function pagePort() {
  if (window !== top) return;
  const frames = new Map();
  function deliver(id, packet) {
    dispatchEvent(new CustomEvent("cf-page-view", { detail:{ id, packet, present:false } }));
  }
  window.addEventListener("message", e => {
    for (const [id, frame] of frames) {
      if (e.source === frame.contentWindow && e.origin === "null")
        deliver(id, { type:"message", origin:e.origin, json:JSON.stringify(e.data) });
    }
  });
  window.webkit ??= {};
  window.webkit.messageHandlers ??= {};
  window.webkit.messageHandlers.pageViews = { postMessage({ id, type, srcDoc, data }) {
    if (type === "mount") {
      const frame = document.createElement("iframe");
      frame.sandbox = "allow-scripts";
      frame.style.cssText = "width:100%;height:100%;border:0;display:block";
      frame.srcdoc = srcDoc;
      frames.set(id, frame);
      document.querySelector('[data-testid="plugin-document"]').append(frame);
      deliver(id, { type:"ready" });
    } else if (type === "post") frames.get(id)?.contentWindow.postMessage(data, "*");
    else if (type === "close") {
      frames.get(id)?.remove();
      frames.delete(id);
    }
  }};
}

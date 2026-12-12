import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { watchFrontendEvents, type FrontendEventView, type PluginPage } from "@/api/plugin";
import { runStream } from "@/api/stream";
import { NativePage, type PageHandle, type PageMessage } from "@/components/files/NativePage";
import { focusOwnPane, forwardFrameChord, replayKey } from "@/components/files/frameInput";
import { usePagePortAvailable } from "@/components/files/useDedicatedView";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { frameChordOf } from "@/keys/frameKeys";
import { useActiveTheme } from "@/lib/theme";
import { useShellPane } from "@/shell/paneContext";
import { actOnElement, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { useViewCtx } from "./context";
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

function documentSource(page: PluginPage) {
  const pkg = page.bundle ? " cf-package:" : "";
  const base = page.bundle ? new URL(".", new URL(page.bundle.entry, "cf-package://bundle/")).href : "";
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' cf-sdk:${pkg}; style-src 'unsafe-inline' cf-sdk:${pkg}; img-src data: blob:${pkg}; font-src data:${pkg}; base-uri ${base ? "cf-package:" : "'none'"}; form-action 'none'">
${base ? `<base href="${base}">` : ""}<script type="importmap">${imports}</script><script>${client}</script>${page.html}`;
}

// Small, disposable presentation preferences. Bound memory across all tabs,
// and never put plugin data in the shell's localStorage.
interface Preference {
  state?: unknown;
  standard?: boolean;
}
const preferences = new Map<string, Preference>();
function remember(id: string, patch: Preference) {
  const next = { ...preferences.get(id), ...patch };
  preferences.delete(id);
  preferences.set(id, next);
  if (preferences.size > 64) preferences.delete(preferences.keys().next().value ?? "");
}

function DocumentBody({ page, version, identity, fail }: PageBodyProps & { fail: () => void }) {
  const { instance, watchKey } = useViewCtx();
  const paneId = useShellPane()?.paneId ?? null;
  const theme = useActiveTheme();
  const handle = useRef<PageHandle | null>(null);
  const [ready, setReady] = useState<PageHandle | null>(null);
  const streams = useRef(new Map<string, () => void>());
  const attach = useCallback((h: PageHandle | null) => {
    for (const stop of streams.current.values()) stop();
    streams.current.clear();
    handle.current = h;
    // A reconnect can deliver a new package with the same version number.
    if (h) setReady(null);
  }, []);
  const lastChord = useRef(-Infinity);
  const srcDoc = useMemo(() => documentSource(page), [page]);
  // A stream of fresh models must not keep a broken document loading forever.
  useEffect(() => {
    if (ready) return;
    const timeout = setTimeout(fail, 5000);
    return () => { clearTimeout(timeout); };
  }, [ready, fail]);
  useEffect(() => {
    if (!ready || ready !== handle.current) return;
    ready.post({
      type: "cf:view:snapshot",
      instance,
      model: page.model ?? null,
      actions: page.actions ?? [],
      events: page.bundle?.events ?? [],
      version,
      theme: theme.slots,
      scheme: theme.scheme,
      state: preferences.get(identity)?.state ?? null,
    }, "*");
  }, [page, version, theme, ready, identity, instance]);

  function receive({ origin, data }: PageMessage) {
    const port = handle.current;
    if (!port || origin !== "null" || typeof data !== "object" || data === null) return;
    const msg = data as Record<string, unknown>;
    if (msg.type === "cf:view:failed") {
      fail();
      return;
    }
    if (msg.type === "cf:view:ready") {
      setReady(port);
      return;
    }
    if (ready !== port) return;
    if (msg.type === "cf:view:watch" || msg.type === "cf:view:unwatch") {
      const source = msg.source;
      if (typeof source !== "string" || !page.bundle?.events.includes(source)) return;
      if (msg.type === "cf:view:unwatch") {
        streams.current.get(source)?.();
        streams.current.delete(source);
      } else if (!streams.current.has(source)) {
        streams.current.set(source, runStream<FrontendEventView>({
          open: (signal) => watchFrontendEvents(instance, version, source, signal),
          onEvent: (event) => { port.post({ type: "cf:view:event", source, ...event }, "*"); },
        }));
      }
      return;
    }
    if (msg.type === "cf:view:remember") {
      if (msg.state !== undefined && JSON.stringify(msg.state).length <= 8192) remember(identity, { state: msg.state });
      return;
    }
    const chord = frameChordOf(data);
    if (chord && port.present()) {
      forwardFrameChord(chord, paneId, lastChord, (key) => {
        port.focusShell();
        replayKey(port.element, key);
      });
      return;
    }
    if (msg.type !== "cf:view:act" || !Number.isSafeInteger(msg.id)) return;
    const reply = (ok: boolean) => {
      if (handle.current === port) port.post({ type: "cf:view:result", id: msg.id, ok }, "*");
    };
    // Read the watch now. A new view may have arrived before React rendered
    // it. No event name, data, context or form values come from the document.
    const { watches, pending } = usePluginSurfacesStore.getState();
    const entry = watches[watchKey];
    if (
      !port.present() || entry?.phase !== "live" || entry.error || entry.instance !== instance ||
      entry.version !== version || msg.version !== version || typeof msg.key !== "string" ||
      pending[watchKey]?.[msg.key] || !entry.view?.page?.actions?.includes(msg.key)
    ) {
      reply(false);
      return;
    }
    void actOnElement(watchKey, msg.key).then(reply);
  }

  return (
    <div className="relative min-h-0 flex-1">
      <NativePage
        srcDoc={srcDoc}
        assets={page.bundle?.assets}
        scheme={theme.scheme}
        background={theme.slots["--cf-surface"] ?? "Canvas"}
        name={page.title}
        testId="plugin-document"
        attach={attach}
        blocked={!ready}
        onMessage={receive}
        onEnter={() => { focusOwnPane(paneId); }}
        onLoad={() => {}}
        onFailed={fail}
      />
      {!ready && <div className="absolute inset-0 bg-cf-surface p-4" role="status" aria-label="Loading view"><Skeleton className="h-20" /></div>}
    </div>
  );
}

export interface PageBodyProps {
  identity: string;
  page: PluginPage;
  version: number;
}

/** The switch and fallback live in the shell, so even a stuck document can
 * be dismissed. Shots, settings and hosts without the router use nodes. */
export function PluginPageBody({ page, version, identity, children }: PageBodyProps & { children: ReactNode }) {
  const available = usePagePortAvailable();
  const [mode, setMode] = useState<"custom" | "standard" | "failed">(() => preferences.get(identity)?.standard ? "standard" : "custom");
  function switchTo(mode: "standard" | "custom") {
    remember(identity, { standard: mode === "standard" });
    setMode(mode);
  }
  const fail = useCallback(() => { setMode("failed"); }, []);
  if (!available) return children;
  const custom = mode === "custom";
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-cf-divider px-4 py-1.5">
        <Button size="xs" variant={custom ? "secondary" : "ghost"} aria-pressed={custom} className="min-w-0" onClick={() => { switchTo("custom"); }}>
          <span className="truncate">{mode === "failed" ? "Retry " : ""}{page.title}</span>
        </Button>
        <Button size="xs" variant={!custom ? "secondary" : "ghost"} aria-pressed={!custom} onClick={() => { switchTo("standard"); }}>{page.bundle ? "Details" : "Standard"}</Button>
        {mode === "failed" && <span role="status" className="text-caption text-cf-text-muted">Custom view failed</span>}
      </div>
      {/* A new document must complete its own handshake, even if its HTML reverts during load. */}
      {custom ? <DocumentBody key={page.bundle ? version : page.html} page={page} version={version} identity={identity} fail={fail} /> : children}
    </>
  );
}

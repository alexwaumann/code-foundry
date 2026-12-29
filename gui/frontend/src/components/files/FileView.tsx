import { useCallback, useEffect, useMemo, useState } from "react";
import { EyeOff } from "lucide-react";
import { pageFailure } from "@/api/pageFailure";
import { isHtmlFile } from "@/components/code/fileKind";
import { DefaultView } from "@/components/plugin/DefaultView";
import { Opening } from "@/components/plugin/PluginSurface";
import { Button } from "@/components/ui/button";
import { openInEditor } from "@/components/viewer/fileActions";
import { FileEmptyState } from "@/components/viewer/states";
import { fileName, resolvePath } from "@/lib/filePath";
import type { LocationChange, ViewLocation } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { useShellPane } from "@/shell/paneContext";
import { usePanelKey } from "@/shell/panelKeyContext";
import { useHeld } from "@/stores/fileEdit";
import { showFile, useFileShows } from "@/stores/fileShows";
import { usePluginsStore } from "@/stores/plugins";
import { useThreadsStore } from "@/stores/threads";
import { ASK_PARAMS, fileTab, withoutParams, type FileTarget } from "@/surfaces/fileTarget";
import { fileLocation } from "@/surfaces/pageLocation";
import { HtmlFile } from "./HtmlFile";
import { findPagePath, takePressedPath } from "./pagePath";
import { useFileHold } from "./useFileHold";

/**
 * A File tab's body: the page of the plugin chosen for it in Settings (pluginsdk/unstable/hostkit/
 * view_role.go, role "file"), else of the view's built-in (internal/store/plugin/builtin.go). Which
 * draws is known once the plugins are: until then neither starts.
 *
 * An HTML file shown Rendered, a thread's page (page.open) too, is the app's own body whatever is
 * chosen (HtmlFile): it runs as itself, and acts for a thread. Its Source goes where any other file
 * goes (FileTarget.look), and so, until the user picks a look in the tab, does one opened at a line
 * or to edit, with a request to edit it, or with text that Code Foundry holds. A thread's request
 * to edit a file, a file opened to edit and a tab that waits for its thread's checkout go to the
 * page, which hears of them in its location. A file that pages may not read but the user may show,
 * such as ~/.npmrc, goes to the plugin's page in the tab where the user opened it from the window or
 * pressed Show, which the tab offers in its place until then (internal/store/filegrant).
 */
export function FileView({ tabId, target }: { tabId: string; target: FileTarget }) {
  const pane = useShellPane();
  const panelKey = usePanelKey();
  const abs = resolvePath(target.base, target.path);
  const loaded = usePluginsStore((s) => s.loaded);
  // Here, not in the page, so that a held tab moves whichever view draws it, and the page hears why.
  const held = useFileHold(target, panelKey);
  const typed = useHeld(abs);
  // The look the user picked in this tab, Rendered also over a line, text held or a request; else
  // Source only for what it alone can show: a line, an edit, text held.
  const rendered = isHtmlFile(abs) && (target.look === "rendered" || (target.look === undefined && !target.edit && target.line === undefined && !typed));
  const shownIn = pane?.tabId ?? tabId;
  // The page opens anew once the user has shown it the file.
  const shows = useFileShows(shownIn);
  if (rendered) return <HtmlFile target={target} held={held} />;
  if (!loaded) return pane?.background ? null : <Opening late />;
  return <PageView key={shows} tabId={shownIn} target={target} held={held} />;
}

function PageView({ tabId, target, held }: { tabId: string; target: FileTarget; held: string | null }) {
  const hidden = useShellPane()?.background;
  const panelKey = usePanelKey();
  const path = usePagePath(target);
  const asker = useThreadsStore((s) => (target.ask ? (s.byId[target.ask.thread]?.name ?? "") : ""));
  // The same object until something in it changes (Snapshot.location).
  const json = JSON.stringify(fileLocation(target, asker, held));
  const location = useMemo(() => JSON.parse(json) as ViewLocation | null, [json]);
  const asked = target.ask?.id ?? "";
  const fileTabId = fileTab(target).id;
  // Dismiss: the request the page was shown ends, and not a newer one that came meanwhile.
  const keep = useCallback(
    (change: LocationChange) => {
      if (change.ask !== null || !asked) return;
      const end = withoutParams(ASK_PARAMS);
      setTabParams(panelKey, fileTabId, (now) => (now.askId === asked ? end(now) : now));
    },
    [panelKey, fileTabId, asked],
  );
  if (path === undefined) return hidden ? null : <Opening late />;
  return <DefaultView view="file" tabId={tabId} target={`file:${path}`} location={location} keep={keep} notShownView={<NotShown tabId={tabId} path={path} />} neverShownView={<NeverShown path={path} />} />;
}

/** In place of the plugin's page of a file that pages may not read, until the user shows it the file in this tab. */
function NotShown({ tabId, path }: { tabId: string; path: string }) {
  const [asking, setAsking] = useState(false);
  const show = () => {
    setAsking(true);
    void showFile(tabId, path).finally(() => { setAsking(false); });
  };
  return (
    <FileEmptyState icon={EyeOff} heading={fileName(path)} detail={<span className="break-normal">It may hold keys or tokens, so plugins see it only when you show it.</span>} testId="file-not-shown">
      <Button size="sm" disabled={asking} onClick={show}>Show</Button>
    </FileEmptyState>
  );
}

/**
 * In place of the plugin's page of a file that pages may never read: it opens in the editor. It
 * names neither what kept it from the page nor whether the file is there, which the tab does not
 * show either, and has no Retry, which could not change that.
 */
function NeverShown({ path }: { path: string }) {
  const open = () => { openInEditor({ project: "", dir: path.slice(0, path.lastIndexOf("/")) || "/", file: path }); };
  return (
    <FileEmptyState icon={EyeOff} heading={fileName(path)} detail={<span className="break-normal">Code Foundry does not show this file.</span>} testId="file-never-shown">
      <Button size="sm" onClick={open}>Open in Editor</Button>
    </FileEmptyState>
  );
}

/** How long until a daemon that did not answer is asked again. */
const RETRY_MS = 3000;

/** What was found last for a file, so that going back to it waits for no answer. */
const lastFound = new Map<string, string>();
const MAX_FOUND = 200;

/**
 * The file a page gets (findPagePath). Undefined until that is known. It is looked up each time the
 * tab comes up, and what was found last time goes until then. The press that opened the tab may
 * have started the lookup (pagePath.ts): the first lookup of a mount takes that one. A lookup that
 * fails gives the page the tab's own path, whose read then says what is wrong; one that the daemon
 * did not answer is asked again, for the file that the path meant.
 */
function usePagePath({ project, base, path, ask }: FileTarget): string | undefined {
  const named = ask !== undefined;
  const key = `${base}\u0000${path}`;
  const [found, setFound] = useState<{ key: string; path: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const target = { project, base, path, named };
    let first: Promise<string> | undefined = takePressedPath(target);
    const run = () => {
      const find = first ?? findPagePath(target, signal);
      first = undefined;
      find.then(
        (path) => {
          if (signal.aborted) return;
          lastFound.delete(key);
          lastFound.set(key, path);
          if (lastFound.size > MAX_FOUND) lastFound.delete(lastFound.keys().next().value ?? "");
          setFound({ key, path });
        },
        (err: unknown) => {
          if (signal.aborted) return;
          setFound({ key, path: resolvePath(base, path) });
          if (pageFailure(err).code === "unavailable") retry = setTimeout(run, RETRY_MS);
        },
      );
    };
    run();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [key, project, base, path, named]);
  return found?.key === key ? found.path : lastFound.get(key);
}

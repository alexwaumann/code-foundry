import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { lookAtPath } from "@/api/files";
import { pageFailure } from "@/api/pageFailure";
import { DefaultView } from "@/components/plugin/DefaultView";
import { Opening } from "@/components/plugin/PluginSurface";
import { leaveReaderAt } from "@/components/plugin/pageState";
import { resolvePath } from "@/lib/filePath";
import type { ViewLocation } from "@/pagelib/view";
import { useShellPane } from "@/shell/paneContext";
import { usePanelKey } from "@/shell/panelKeyContext";
import { fileEditKey, useFileEdit } from "@/stores/fileEdit";
import { readerPlaceOf } from "@/stores/fileFind";
import { useChosenSurface } from "@/stores/pluginViews";
import { fileTab, type FileTarget } from "@/surfaces/fileTarget";
import { FileTab } from "./FileTab";
import { findMissing } from "./findMissing";
import { previewKindOf } from "./previews/registry";

/**
 * A File tab's body: the app's own viewer (FileTab), or the page of the plugin chosen for it in
 * Settings (pluginsdk/unstable/hostkit/view_role.go, role "file"). Nothing here waits for a plugin: without one
 * that is chosen and running, the viewer is drawn at once.
 *
 * Some files stay with the viewer whatever is chosen: one a thread asked the user to edit, one
 * that waits for its thread's checkout, an HTML page, which runs as itself, and one being
 * edited. So do a folder and a file the daemon cannot read, and one that pages may not (the
 * daemon refuses the surface, and DefaultView shows its children).
 */
export function FileView({ tabId, target }: { tabId: string; target: FileTarget }) {
  const pane = useShellPane();
  const panelKey = usePanelKey();
  const chosen = useChosenSurface("file") !== null;
  const editKey = fileEditKey(panelKey, fileTab(target).id);
  const session = useFileEdit(editKey);
  const editing = session !== undefined;
  const page = previewKindOf(resolvePath(target.base, target.path), null)?.id === "html";
  const builtIn = !chosen || page || editing || !!(target.page || target.edit || target.ask || target.heldFor);
  // The plugin gave way to the viewer: the user switched to it, or the page cannot be shown.
  // The viewer has one place here, whatever it is drawn for, so an edit that starts or ends
  // while it stands in for the page leaves it as it is.
  const [gaveWay, setGaveWay] = useState(false);
  const shownIn = pane?.tabId ?? tabId;
  // The page goes on where the editor was, which knows its own lines only.
  const onLeave = () => {
    const at = chosen && session?.view ? readerPlaceOf(editKey) : null;
    if (at && session) leaveReaderAt(shownIn, { path: session.path, line: at.line + 1, seq: target.line ? target.seq ?? 0 : undefined });
  };
  return (
    <>
      {chosen && (!builtIn || gaveWay) && (
        // What the plugin's side has to say, such as Retry, is not for a file being edited.
        <div className={builtIn ? "hidden" : "contents"}>
          <PageView tabId={shownIn} target={target}>
            <GaveWay tell={setGaveWay} />
          </PageView>
        </div>
      )}
      {/* Of the viewer's files only an HTML page is kept behind another tab. The pane keeps a
          plugin's page there too, whose viewer must not start when the page goes. */}
      {(builtIn || gaveWay) && (page || !pane?.background) && (
        <Leaving tell={onLeave}>
          <FileTab target={target} />
        </Leaving>
      )}
    </>
  );
}

/** Tells that what is in it goes, while that is still on screen: React ends a parent's layout effects first. */
function Leaving({ tell, children }: { tell: () => void; children: ReactNode }) {
  const last = useRef(tell);
  useLayoutEffect(() => { last.current = tell; });
  useLayoutEffect(() => () => { last.current(); }, []);
  return children;
}

/** Where PageView would draw the app's viewer. It tells FileView, which has it, before anything is painted. */
function GaveWay({ tell }: { tell: (gaveWay: boolean) => void }) {
  useLayoutEffect(() => {
    tell(true);
    return () => { tell(false); };
  }, [tell]);
  return null;
}

function PageView({ tabId, target, children }: { tabId: string; target: FileTarget; children: ReactNode }) {
  const hidden = useShellPane()?.background;
  const path = usePagePath(target);
  const { line, endLine, seq = 0 } = target;
  const location = useMemo<ViewLocation | null>(() => (line ? { line, ...(endLine && { endLine }), seq } : null), [line, endLine, seq]);
  if (path === undefined) return hidden ? null : <Opening late />;
  if (path === null) return children;
  return (
    <DefaultView view="file" tabId={tabId} target={`file:${path}`} location={location}>
      {children}
    </DefaultView>
  );
}

/** How long until a daemon that did not answer is asked again. */
const RETRY_MS = 3000;

/** What was found last for a file, so that going back to it waits for no answer. */
const lastFound = new Map<string, string | null>();
const MAX_FOUND = 200;

/**
 * The file a page gets: the tab's, absolute, or the one its path meant (findMissing), as FileTab
 * finds it. Undefined until that is known; null for what only the viewer shows. It is looked up
 * each time the tab comes up, and what was found last time goes until then.
 */
function usePagePath({ project, base, path }: FileTarget): string | null | undefined {
  const key = `${base}\u0000${path}`;
  const [found, setFound] = useState<{ key: string; path: string | null }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const find = async () => {
      const file = await lookAtPath(base, path, signal);
      if (file.isDir) return null;
      const abs = file.path || resolvePath(base, path);
      return (file.notFound && project ? await findMissing(project, base, abs, signal) : null) ?? abs;
    };
    const run = () => {
      find().then(
        (path) => {
          if (signal.aborted) return;
          lastFound.delete(key);
          lastFound.set(key, path);
          if (lastFound.size > MAX_FOUND) lastFound.delete(lastFound.keys().next().value ?? "");
          setFound({ key, path });
        },
        (err: unknown) => {
          if (signal.aborted) return;
          setFound({ key, path: null });
          if (pageFailure(err).code === "unavailable") retry = setTimeout(run, RETRY_MS);
        },
      );
    };
    run();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [key, project, base, path]);
  return found?.key === key ? found.path : lastFound.get(key);
}

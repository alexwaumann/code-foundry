import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EyeOff } from "lucide-react";
import { lookAtPath } from "@/api/files";
import { pageFailure } from "@/api/pageFailure";
import { DefaultView } from "@/components/plugin/DefaultView";
import { Opening } from "@/components/plugin/PluginSurface";
import { leaveReaderAt } from "@/components/plugin/pageState";
import { bindTabMenu } from "@/components/plugin/tabMenu";
import { Button } from "@/components/ui/button";
import { FileEmptyState } from "@/components/viewer/states";
import { fileName, resolvePath } from "@/lib/filePath";
import { notify } from "@/lib/notify";
import type { LocationChange, ViewLocation } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { tabInFrontNow, useShellPane } from "@/shell/paneContext";
import { usePanelKey } from "@/shell/panelKeyContext";
import { fileEditKey, handOver, useFileEdit, useHeld } from "@/stores/fileEdit";
import { readerPlaceOf } from "@/stores/fileFind";
import { showFile, useFileShows } from "@/stores/fileShows";
import { usePluginsStore } from "@/stores/plugins";
import { pageSurface, useViewChoice } from "@/stores/pluginViews";
import { useThreadsStore } from "@/stores/threads";
import { ASK_PARAMS, fileTab, withoutParams, type FileTarget } from "@/surfaces/fileTarget";
import { fileLocation } from "@/surfaces/pageLocation";
import { FileTab } from "./FileTab";
import { findMissing } from "./findMissing";
import { HtmlFile } from "./HtmlFile";
import { previewKindOf } from "./previews/registry";
import { useFileHold } from "./useFileHold";

/**
 * A File tab's body: the page of the plugin chosen for it in Settings (pluginsdk/unstable/hostkit/
 * view_role.go, role "file"), else of the view's built-in (internal/store/plugin/builtin.go), else
 * the app's own viewer (FileTab). While the app still has that viewer, the built-in's tab menu
 * switches to it, for the user's trial (DefaultView). Which draws is known once the plugins are:
 * until then neither starts, so that the viewer does not take up text that the page then holds.
 *
 * An HTML file shown Rendered, a thread's page (page.open) too, is the app's own body whatever is
 * chosen (HtmlFile): it runs as itself, and acts for a thread. Its Source goes where any other file
 * goes (FileTarget.look), and so, until the user picks a look in the tab, does one opened at a line
 * or to edit, with a request to edit it, or with text that Code Foundry holds. Some files stay with
 * the viewer whatever is chosen: one that the viewer edits, after a switch to it, until the switch
 * back hands its text to the page (handOver); one it cannot hand over stays, with the switch in the
 * tab menu and why in a toast. So do a folder
 * and a file the daemon cannot read, and one that no page may ever read (the daemon refuses the
 * surface, and DefaultView shows its children). A thread's request to edit a file, a file opened to
 * edit and a tab that waits for its thread's checkout go to the page, which hears of them in its
 * location. A file that pages may not read but the user may show, such as ~/.npmrc, goes to the
 * plugin's page in the tab where the user opened it from the window or pressed Show, which the tab
 * offers in its place until then (internal/store/filegrant).
 */
export function FileView({ tabId, target }: { tabId: string; target: FileTarget }) {
  const pane = useShellPane();
  const panelKey = usePanelKey();
  // A viewer for some files only (its manifest's files) is no choice for the others.
  const abs = resolvePath(target.base, target.path);
  const loaded = usePluginsStore((s) => s.loaded);
  const choice = useViewChoice("file", abs);
  const paged = pageSurface(choice) !== null;
  const editKey = fileEditKey(panelKey, fileTab(target).id);
  const session = useFileEdit(editKey);
  const editing = session !== undefined;
  // Here, not in the viewer, so that a held tab moves whichever draws it, and the page hears why.
  const held = useFileHold(target, panelKey);
  const html = previewKindOf(abs, null)?.id === "html";
  const typed = useHeld(abs);
  // The look the user picked in this tab, Rendered also over a line, text held or a request; else
  // Source only for what it alone can show: a line, as the app's own viewer did, an edit, text held.
  // A session of the viewer's keeps it, as its switch is hidden while there are edits, and it
  // leaves a clean one on the way to Rendered.
  const rendered = html && !editing && (target.look === "rendered" || (target.look === undefined && !target.edit && target.line === undefined && !typed));
  // The app's own viewer draws.
  const own = !paged || editing;
  // The plugin gave way to the viewer: the user switched to it, or the page cannot be shown.
  // The viewer has one place here, whatever it is drawn for, so an edit that starts or ends
  // while it stands in for the page leaves it as it is.
  const [gaveWay, setGaveWay] = useState(false);
  const shownIn = pane?.tabId ?? tabId;
  // Back to the built-in: what the viewer edits goes over to its page, or stays, and the user hears why.
  const switchBack = useCallback(() => {
    void handOver(editKey).then((kept) => {
      if (kept) notify({ level: "info", title: "The edits stay in the original", description: kept });
    });
  }, [editKey]);
  // The page came back in front, by the user's switch. Behind another tab the pane keeps the page
  // with the user's choice, and the viewer its text; a tab that closes ends this component's layout
  // effects before the page's, and so tells nothing.
  const paneId = pane?.paneId ?? null;
  const back = useRef(() => {});
  useLayoutEffect(() => {
    back.current = () => {
      if (!tabInFrontNow(paneId, shownIn)) return;
      setGaveWay(false);
      switchBack();
    };
    return () => { back.current = () => {}; };
  }, [paneId, shownIn, switchBack]);
  const tell = useCallback((gave: boolean) => {
    if (gave) setGaveWay(true);
    else back.current();
  }, []);
  // The viewer keeps an edit that it could not hand over, or that it had when the tab came back
  // (a move to another pane): the built-in's page is not there to offer the way back, so this does.
  const offer = !!choice.builtIn && !choice.chosen && !choice.standIn && editing && !gaveWay && !pane?.background;
  useLayoutEffect(() => {
    if (!offer) return;
    return bindTabMenu(shownIn, "fallback", { title: "Switch to Built-in", run: switchBack });
  }, [offer, shownIn, switchBack]);
  // The page opens anew once the user has shown it the file.
  const shows = useFileShows(shownIn);
  // The page goes on where the editor was, which knows its own lines only.
  const onLeave = () => {
    const at = paged && session?.view ? readerPlaceOf(editKey) : null;
    if (at && session) leaveReaderAt(shownIn, { path: session.path, line: at.line + 1, seq: target.line ? target.seq ?? 0 : undefined });
  };
  if (rendered) return <HtmlFile target={target} held={held} />;
  if (!loaded && !editing) return pane?.background ? null : <Opening late />;
  return (
    <>
      {paged && (!own || gaveWay) && (
        // What the plugin's side has to say, such as Retry, is not for a file being edited. Once the
        // page has given way, that goes above the viewer, which has the rest of the tab: a built-in's
        // surface grows (flex-1) though it draws nothing then, and would take half.
        <div className={own ? "hidden" : gaveWay ? "flex shrink-0 flex-col" : "contents"}>
          <PageView key={shows} tabId={shownIn} target={target} held={held}>
            <GaveWay tell={tell} />
          </PageView>
        </div>
      )}
      {/* The pane keeps a plugin's page behind another tab, whose viewer must not start when the page goes. */}
      {(own || gaveWay) && !pane?.background && (
        <Leaving tell={onLeave}>
          <FileTab target={target} held={held} />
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

function PageView({ tabId, target, held, children }: { tabId: string; target: FileTarget; held: string | null; children: ReactNode }) {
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
  if (path === null) return children;
  return (
    <DefaultView view="file" tabId={tabId} target={`file:${path}`} location={location} keep={keep} notShownView={<NotShown tabId={tabId} path={path} />}>
      {children}
    </DefaultView>
  );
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

/** How long until a daemon that did not answer is asked again. */
const RETRY_MS = 3000;

/** What was found last for a file, so that going back to it waits for no answer. */
const lastFound = new Map<string, string | null>();
const MAX_FOUND = 200;

/**
 * The file a page gets: the tab's, absolute, or the one its path meant (findMissing), as FileTab
 * finds it. A file that a request lets the user make is the one named: a namesake elsewhere is
 * not it. Undefined until that is known; null for what only the viewer shows. It is looked up
 * each time the tab comes up, and what was found last time goes until then.
 */
function usePagePath({ project, base, path, ask }: FileTarget): string | null | undefined {
  const named = ask !== undefined;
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
      return (file.notFound && project && !named ? await findMissing(project, base, abs, signal) : null) ?? abs;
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
  }, [key, project, base, path, named]);
  return found?.key === key ? found.path : lastFound.get(key);
}

import { useMemo, useRef, useState } from "react";
import { FileQuestion, Folder, Pencil, TriangleAlert } from "lucide-react";
import { canEdit, readFile, type FileReadView } from "@/api/files";
import { fileIconOf, formatSize } from "@/components/code/fileKind";
import { FinderIcon } from "@/components/icons/AppIcon";
import { HtmlPreview } from "@/components/page/HtmlPreview";
import { Button } from "@/components/ui/button";
import { revealInFinder, type FilePlace } from "@/components/viewer/fileActions";
import { FileActions, FileHeader, HeaderAction, HeaderMeta, ModeSwitch } from "@/components/viewer/FileHeader";
import { FileEmptyState, FileLoading, NoticeBar } from "@/components/viewer/states";
import { useDebounced, useFileChanges, useOnWindowVisible, useTabRead, useWorktreeChanges } from "@/components/viewer/useTabRead";
import { dirPart, fileName, relativeTo, resolvePath } from "@/lib/filePath";
import { useNow } from "@/lib/clock";
import { tildify } from "@/lib/path";
import { ago } from "@/lib/pr/model";
import { setTabParams } from "@/shell/host";
import { usePanelKey } from "@/shell/panelKeyContext";
import { fileTab, withLook, type FileTarget } from "@/surfaces/fileTarget";
import { findMissing } from "./findMissing";

const GONE_TOO = { gone: true } as const;
const LOOKS = [
  { value: "rendered", label: "Rendered" },
  { value: "source", label: "Source" },
];

/**
 * A File tab's body for an HTML file shown Rendered, and for a thread's own page (page.open):
 * the page live at its grant, its scripts run, with the trust footer and the bridge that acts for
 * its thread (HtmlPreview), under the file's header. It is the app's own whatever view is chosen
 * for File tabs, as it is a page that acts for a thread. Its Source is that view's (FileView), and
 * so is every edit: Source in the switch hands this tab to it (FileTarget.look), as do the pencil
 * (the tab opened to edit), and, until a look is picked, a line to show, a request to edit the file
 * and text of it that Code Foundry holds. Read through useTabRead: the page loads again when the
 * file's text changes, and on Refresh.
 */
export function HtmlFile({ target, held }: { target: FileTarget; held: string | null }) {
  const { project, base, path, line, page } = target;
  const key = `${base}\u0000${path}`;
  const panelKey = usePanelKey();
  const tabId = fileTab(target).id;
  // A path not found at base is looked for once in the checkout, as a page's path is (pagePath.ts).
  const found = useRef<{ key: string; path: string | null } | null>(null);
  const read = useTabRead<FileReadView>(key, async (signal) => {
    const tried = found.current?.key === key ? found.current : null;
    const first = await readFile(base, tried?.path ?? path, undefined, signal);
    if (tried || !first.notFound || !project) return first;
    const alt = await findMissing(project, base, first.path || resolvePath(base, path), signal);
    found.current = { key, path: alt };
    if (alt === null) return first;
    const second = await readFile(base, alt, undefined, signal);
    return second.notFound ? first : second;
  });
  const { reload } = read;
  const later = useDebounced(reload);
  const file = read.data;
  const abs = file?.path || resolvePath(base, path);
  useOnWindowVisible(later);
  useWorktreeChanges(project, project ? base : null, later);
  useFileChanges(abs, later, GONE_TOO);
  // Refresh presses: the page loads again even when the file did not change.
  const [refreshes, setRefreshes] = useState(0);

  const name = fileName(abs) || abs;
  const rel = project ? relativeTo(abs, base) : null;
  const dir = rel !== null ? dirPart(rel) : tildify(dirPart(abs));
  const place = useMemo<FilePlace>(() => ({ project, dir: base || dirPart(abs), file: abs }), [project, base, abs]);
  const text = file?.text ?? null;
  const shown = file !== null && !file.notFound && !file.isDir;
  // A whole text read: a cut one would copy part of the file.
  const contents = shown && text !== null && !file.truncated ? () => text : undefined;
  const editable = held === null && canEdit(file);
  const edit = () => {
    setTabParams(panelKey, tabId, (p) => ({ ...p, edit: "1" }));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="file-tab" data-path={abs} data-kind="html" data-mode="rendered" data-loading={read.loading || undefined}>
      <FileHeader
        icon={fileIconOf(abs, file?.mime)}
        name={name}
        dir={dir}
        fullPath={abs}
        actions={<FileActions place={place} line={line} onRefresh={() => { setRefreshes((n) => n + 1); reload(); }} contents={contents} extra={editable && <HeaderAction icon={Pencil} label="Edit" pressed={false} testId="file-edit" onClick={edit} />} />}
      >
        {shown && text !== null && (
          <ModeSwitch
            options={LOOKS}
            value="rendered"
            onChange={(m) => {
              if (m === "source") setTabParams(panelKey, tabId, withLook("source"));
            }}
            label="Show as"
            testId="file-mode"
          />
        )}
        {shown && <HeaderMeta testId="file-meta"><SavedAgo ms={file.modifiedAtMs} />{file.modifiedAtMs !== null && " · "}{formatSize(file.size)}</HeaderMeta>}
      </FileHeader>
      {held && <NoticeBar testId="file-held">{held}</NoticeBar>}
      {file && read.error && <NoticeBar testId="file-refresh-error">Refresh failed: {read.error}</NoticeBar>}
      <HtmlBody file={file} error={read.error} reload={reload} abs={abs} name={name} place={place} page={page} refreshes={refreshes} />
    </div>
  );
}

function HtmlBody({ file, error, reload, abs, name, place, page, refreshes }: { file: FileReadView | null; error: string | null; reload: () => void; abs: string; name: string; place: FilePlace; page: FileTarget["page"]; refreshes: number }) {
  const retry = (
    <Button variant="outline" size="sm" onClick={reload} data-testid="file-retry">
      Retry
    </Button>
  );
  if (!file && error)
    return (
      <FileEmptyState icon={TriangleAlert} heading="Cannot read the file" detail={error} testId="file-error">
        {retry}
      </FileEmptyState>
    );
  if (!file) return <FileLoading />;
  if (file.notFound)
    return (
      <FileEmptyState icon={FileQuestion} heading="File not found" detail={tildify(abs)} testId="file-not-found">
        {retry}
      </FileEmptyState>
    );
  if (file.isDir)
    return (
      <FileEmptyState icon={Folder} heading="This is a folder" detail={tildify(abs)} testId="file-folder">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            revealInFinder(place);
          }}
        >
          <FinderIcon aria-hidden />
          Open in Finder
        </Button>
      </FileEmptyState>
    );
  return <HtmlPreview path={abs} text={file.text ?? ""} name={name} page={page} reloads={refreshes} />;
}

/** "saved 2m ago" in the meta; nothing when the time is not known. */
function SavedAgo({ ms }: { ms: number | null }) {
  const now = useNow(30_000);
  return ms === null ? null : <>saved {ago(ms, now)}</>;
}

import { useEffect, useState } from "react";
import { ChevronDown, FileText } from "lucide-react";
import { inferFiles, type InferredTarget } from "@/api/files";
import type { FinderSourceView } from "@/api/filesystem";
import { TAG_ACCENT, tagClass } from "@/components/compose/tagStyle";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { normalizePath } from "@/lib/filePath";
import { chipTarget, type PathMatch } from "@/lib/pathChips";
import { cn } from "@/lib/utils";
import { openFileInPanel } from "@/stores/filePanel";

interface Props {
  match: PathMatch;
  sources: FinderSourceView[];
  names: Record<string, string>;
}

/** Two verified hits are enough to show the chooser. Fetch its rows only
 * while open, rechecking the targets in case the checkout has changed. */
export function FileChoices(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <span
          role="button"
          tabIndex={0}
          aria-label={`Choose file for ${props.match.text}`}
          className={tagClass(false, cn(TAG_ACCENT.file, "cursor-pointer font-mono font-normal select-text focus-visible:outline-2 focus-visible:outline-cf-focus/60"))}
          onClick={(e) => { e.stopPropagation(); }}
        >
          <FileText className="size-[1em] shrink-0 opacity-70" aria-hidden />
          <span className="min-w-0 truncate [direction:rtl]"><bdi>{props.match.text}</bdi></span>
          <ChevronDown className="size-[1em] shrink-0" aria-hidden />
        </span>
      </DropdownMenuTrigger>
      {open && <ChoiceList {...props} />}
    </DropdownMenu>
  );
}

function ChoiceList({ match, sources, names }: Props) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ offset: number; matches: InferredTarget[]; more: boolean }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void inferFiles(sources, [normalizePath(match.path)], offset, signal).then(([result]) => {
      if (!signal.aborted) setPage({ offset, matches: result?.matches ?? [], more: result?.more ?? false });
    }, () => {
      if (!signal.aborted) setFailed(true);
    });
    return () => { controller.abort(); };
  }, [sources, match.path, offset]);
  const ready = page?.offset === offset;
  return (
    <DropdownMenuContent align="start" className="max-w-[min(32rem,90vw)]" onClick={(e) => { e.stopPropagation(); }}>
      {offset > 0 && <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setOffset(offset - 50); setFailed(false); }}>Previous files</DropdownMenuItem>}
      {failed || !ready || !page.matches.length ? (
        <DropdownMenuItem disabled>{failed ? "Couldn’t load files" : ready ? "No matching files" : "Loading files…"}</DropdownMenuItem>
      ) : page.matches.map((file) => (
        <DropdownMenuItem key={file.base + "/" + file.path} onSelect={() => {
          openFileInPanel("current", chipTarget({ path: file.path, ...(match.line !== undefined && { line: match.line }) }, file));
        }}>
          <FileText aria-hidden />
          <span className="shrink-0 text-cf-text-muted">{names[file.project] ?? file.project}</span>
          <span className="min-w-0 break-all font-mono">{file.path}</span>
        </DropdownMenuItem>
      ))}
      {ready && page.more && <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setOffset(offset + page.matches.length); }}>Next files</DropdownMenuItem>}
    </DropdownMenuContent>
  );
}

import { useEffect, useState } from "react";
import { ChevronDown, FileText } from "lucide-react";
import { inferChoices, type InferredTarget } from "@/api/files";
import { pageFailure } from "@/api/pageFailure";
import type { FinderSourceView } from "@/api/filesystem";
import { IN_DRAWN_LINE, TAG_ACCENT, tagClass } from "@/components/compose/tagStyle";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { normalizePath } from "@/lib/filePath";
import { chipTarget, type PathMatch } from "@/lib/pathChips";
import { cn } from "@/lib/utils";
import { openFileInPanel, pressFile } from "@/stores/filePanel";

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
          className={tagClass(false, cn(TAG_ACCENT.file, IN_DRAWN_LINE, "cursor-pointer font-mono font-normal select-text focus-visible:outline-2 focus-visible:outline-cf-focus/60"))}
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
  // file.infer pages by the next of the page before: Previous goes back to a cursor kept.
  const [cursors, setCursors] = useState<readonly string[]>([""]);
  const [at, setAt] = useState(0);
  const after = cursors[at] ?? "";
  const [page, setPage] = useState<{ after: string; matches: InferredTarget[]; next: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void inferChoices(sources, normalizePath(match.path), after, signal).then((result) => {
      if (!signal.aborted) setPage({ after, ...result });
    }, (err: unknown) => {
      if (signal.aborted) return;
      // The files moved since the page before: start again from the first.
      if (after && pageFailure(err).code === "changed") {
        setCursors([""]);
        setAt(0);
        return;
      }
      setFailed(true);
    });
    return () => { controller.abort(); };
  }, [sources, match.path, after]);
  const ready = page?.after === after;
  return (
    <DropdownMenuContent align="start" className="max-w-[min(32rem,90vw)]" onClick={(e) => { e.stopPropagation(); }}>
      {at > 0 && <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setAt(at - 1); setFailed(false); }}>Previous files</DropdownMenuItem>}
      {failed || !ready || !page.matches.length ? (
        <DropdownMenuItem disabled>{failed ? "Couldn’t load files" : ready ? "No matching files" : "Loading files…"}</DropdownMenuItem>
      ) : page.matches.map((file) => (
        <DropdownMenuItem key={file.base + "/" + file.path} onPointerDown={() => {
          pressFile("current", chipTarget({ ...match, path: file.path }, file));
        }} onSelect={() => {
          openFileInPanel("current", chipTarget({ ...match, path: file.path }, file));
        }}>
          <FileText aria-hidden />
          <span className="shrink-0 text-cf-text-muted">{names[file.project] ?? file.project}</span>
          <span className="min-w-0 break-all font-mono">{file.path}</span>
        </DropdownMenuItem>
      ))}
      {ready && page.next && <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setCursors([...cursors.slice(0, at + 1), page.next]); setAt(at + 1); }}>Next files</DropdownMenuItem>}
    </DropdownMenuContent>
  );
}

import { useState, type ReactNode } from "react";
import { FileDiff, FileX, ImageIcon, TriangleAlert } from "lucide-react";
import { readChangedFile } from "@/api/changes";
import type { CompareFileSidesView, CompareSideView, CompareTarget } from "@/api/compare";
import type { DiffSelection } from "@/components/code/CodeDiff";
import { useCompared } from "@/components/code/useCompared";
import { DiffCode } from "@/components/changes/DiffCode";
import { modeChange, type FileRow } from "@/lib/changes";
import { FileHeader } from "@/components/viewer/FileHeader";
import { FileEmptyState, FileLoading, NoticeBar } from "@/components/viewer/states";
import { useBlobSrc } from "@/components/viewer/useBlobSrc";
import { useTabRead } from "@/components/viewer/useTabRead";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { imageType, isReviewImage } from "@/ember/lib/emberReview";
import { cn } from "@/lib/utils";

type FileProps = { target: CompareTarget; file: FileRow; pair: [FileRow, FileRow] | null };

async function readFile({ target, file, pair }: FileProps, signal: AbortSignal): Promise<CompareFileSidesView> {
  const read = (row: FileRow) => readChangedFile(target, row.path, row.oldPath, signal, { includeBinary: isReviewImage(row) });
  if (!pair) return read(file);
  const [before, after] = await Promise.all([read(pair[0]), read(pair[1])]);
  return { old: before.new, new: after.new, status: "A", error: before.error || after.error };
}

/** Only rows returned for this comparison can be read. The base is pinned to the
 * list's resolved commit, while the working tree is read at selection time. */
export function ReviewFile(props: FileProps) {
  const { file, pair } = props;
  const read = useTabRead(file.path, (signal) => readFile(props, signal));
  const sides = read.data;
  const error = read.error || sides?.error;
  const [mode, setMode] = useState("both");
  const image = isReviewImage(file) && sides && (pair || sides.old.binary || sides.new.binary || sides.old.truncated || sides.new.truncated);
  const before = pair?.[0].path ?? (file.oldPath || file.path);
  const after = pair?.[1].path ?? file.path;
  const changed = !!sides?.status && (sides.old.present || sides.new.present);
  const became = modeChange(file);
  const both = image && sides.old.present && sides.new.present;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <FileHeader
        icon={image ? ImageIcon : FileDiff} name={file.name} dir={file.dir}
        fullPath={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path} whenTruncated={!file.oldPath}
        actions={both && (
          <RadioGroup variant="segmented" size="sm" aria-label="Compare images" value={mode} onValueChange={setMode}>
            <RadioGroupChoice value="before">Before</RadioGroupChoice>
            <RadioGroupChoice value="both">Both</RadioGroupChoice>
            <RadioGroupChoice value="after">After</RadioGroupChoice>
          </RadioGroup>
        )}
      />
      {!error && changed && became && <NoticeBar testId="review-mode">{became}</NoticeBar>}
      {error ? (
        <FileEmptyState icon={TriangleAlert} heading="Cannot read the diff" detail={error} testId="review-file-error">
          <Button variant="outline" size="sm" onClick={read.reload}>Retry</Button>
        </FileEmptyState>
      ) : !sides ? (
        <FileLoading />
      ) : !changed && became ? (
        <FileEmptyState icon={FileDiff} heading="No changes in the contents" detail={became} testId="review-mode-only" />
      ) : !changed ? (
        <FileEmptyState icon={FileDiff} heading="This file has no changes now" detail="Refresh the comparison to update the file list." testId="review-unchanged" />
      ) : image ? (
        <div className="@container min-h-0 flex-1 overflow-auto bg-cf-surface-sunken/50" tabIndex={0}>
          {pair && <NoticeBar testId="review-pair">Both captures are new files in the current working tree.</NoticeBar>}
          <div className={cn("grid items-start gap-3 p-3", both && mode === "both" && "@min-[550px]:grid-cols-2")}>
            {(pair || sides.old.present) && mode !== "after" && <Capture label="Before" path={before} side={sides.old} />}
            {(pair || sides.new.present) && mode !== "before" && <Capture label="After" path={after} side={sides.new} />}
          </div>
        </div>
      ) : sides.old.binary || sides.new.binary ? (
        <FileEmptyState icon={FileX} heading="Binary file" detail="No preview is available for this file." testId="review-binary" />
      ) : (
        <TextChanges sides={sides} file={file} />
      )}
    </div>
  );
}

export function Capture({ label, path, side, overlay }: {
  label: string; path: string; side: CompareSideView;
  overlay?: (size: { width: number; height: number }) => ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const mime = imageType(path);
  const src = useBlobSrc(side.bytes ?? null, mime ?? "");
  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="flex items-center gap-2 text-caption-sm">
        <span className="text-label text-cf-text">{label}</span>
        <span className="min-w-0 truncate">{path}</span>
        <span className="ml-auto shrink-0 tabular-nums">{size && String(size.width) + " × " + String(size.height)}</span>
      </figcaption>
      {side.truncated ? (
        <p className="text-caption">Image exceeds the 1 MiB comparison limit.</p>
      ) : !mime || !side.bytes || failed ? (
        <p className="text-caption">This image could not be displayed.</p>
      ) : (
        <div className="relative mx-auto w-fit max-w-full rounded-md border border-cf-border">
          <img ref={src} alt={`${label}: ${path}`} className="block max-w-full rounded-md"
            onError={() => { setFailed(true); }}
            onLoad={({ currentTarget: img }) => { setSize({ width: img.naturalWidth, height: img.naturalHeight }); }} />
          {size && overlay?.(size)}
        </div>
      )}
    </figure>
  );
}

export function TextChanges({ sides, file, selection }: { sides: CompareFileSidesView; file: FileRow; selection?: DiffSelection }) {
  const diff = useCompared(
    sides.old.present ? { name: file.oldPath || file.path, contents: sides.old.text } : null,
    { name: file.path, contents: sides.new.text },
  );
  if (!diff) return <FileLoading />;
  const lines = diff.hunks.reduce((n, h) => n + h.unifiedLineCount, 0);
  return (
    <>
      {(sides.old.truncated || sides.new.truncated) && <NoticeBar testId="review-truncated">This diff is incomplete. Each side is limited to 1 MiB.</NoticeBar>}
      {lines ? <DiffCode input={{ fileDiff: diff, selection }} lines={lines} /> : (
        <FileEmptyState icon={FileDiff} heading="No text changes to display" detail={file.oldPath ? `Renamed from ${file.oldPath}` : undefined} testId="review-no-text" />
      )}
    </>
  );
}

import { useContext, useState, type ReactNode } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { citeChipLabel, citeChipShowsComment } from "@/lib/citation";
import { tagLabel } from "@/lib/prompt";
import { cn } from "@/lib/utils";
import { useEditingCitation } from "@/stores/cite";
import { editChip } from "@/stores/citeComment";
import { useCitation } from "@/stores/compose";
import { useProjectsStore } from "@/stores/projects";
import { useSkillDescription } from "@/stores/skills";
import { AttachmentChip } from "./AttachmentChip";
import { CitationPreview } from "./CitationPreview";
import { QuoteGlyph } from "./QuoteGlyph";
import { isNamedTag, type NamedTagKind } from "@/lib/namedTags";
import { useNamedTagInfo } from "./namedTagInfo";
import "./namedTagKinds";
import { fileTagTip, TagDraftContext, TagMultiProjectContext, tagOf } from "./tagContext";
import { NAMED_ACCENT, TAG_ACCENT, tagClass } from "./tagStyle";
import { usePrTagInfo, useThreadTagInfo } from "./useTagInfo";

/** A project's name for a tag ("" for none, the id when the project is gone). */
function useProjectName(projectId: string): string {
  return useProjectsStore((s) => (projectId ? (s.byId[projectId]?.name ?? projectId) : ""));
}

/**
 * A text-only tag (a skill, a file, a thread, a pull request, a named tag) with a hover tooltip: one
 * line saying what it is, an optional muted second line. The app root's TooltipProvider
 * sets the delays. `accent` overrides the kind's (a pull request's state). A null `tip`
 * shows none (the content is left out, so the trigger stays as it is).
 */
function TextTag({
  kind,
  label,
  selected,
  ariaLabel,
  tip,
  detail,
  data,
  accent,
}: {
  kind: "skill" | "file" | "thread" | "pr" | NamedTagKind;
  accent?: string;
  label: string;
  selected: boolean;
  ariaLabel: string;
  tip: ReactNode | null;
  detail: string;
  data: Record<string, string | undefined>;
}) {
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>
        <NodeViewWrapper as="span" data-testid="prompt-tag" data-tag-kind={kind} {...data} role="img" aria-label={ariaLabel} className={tagClass(selected, accent ?? (kind in TAG_ACCENT ? TAG_ACCENT[kind as keyof typeof TAG_ACCENT] : NAMED_ACCENT))}>
          <span className="truncate">{label}</span>
        </NodeViewWrapper>
      </TooltipTrigger>
      {tip !== null && (
        <TooltipContent side="top" className="max-w-80 px-2.5 py-1.5 text-body-sm" data-testid="prompt-tag-tooltip">
          <p>{tip}</p>
          {detail && <p className="mt-0.5 text-cf-text-muted">{detail}</p>}
        </TooltipContent>
      )}
    </Tooltip>
  );
}

function SkillTag({ name, projectId, selected }: { name: string; projectId: string; selected: boolean }) {
  const project = useProjectName(projectId);
  const description = useSkillDescription(projectId, name);
  const scope = projectId ? `Project skill · ${project}` : "User skill";
  return (
    <TextTag
      kind="skill"
      label={`/${name}`}
      selected={selected}
      ariaLabel={`Skill /${name}, ${scope}`}
      tip={scope}
      detail={description}
      data={{ "data-skill": name, "data-project": projectId || undefined }}
    />
  );
}

/**
 * A file or directory: the tooltip is its path (a directory's ends with "/"), prefixed
 * with the project's name when the draft has more than one project
 * (`api/internal/api/thread.go`). A file at a line reads `name:24`, its path `path:24`.
 * None when the path is the label (a file at the project's root).
 */
function FileTag({ projectId, path, line, selected }: { projectId: string; path: string; line: number | undefined; selected: boolean }) {
  const project = useProjectName(projectId);
  const multi = useContext(TagMultiProjectContext);
  const label = tagLabel({ tagKind: "file", projectId, path, ...(line === undefined ? {} : { line }) });
  const tip = fileTagTip({ label, project, path, line, multi });
  return (
    <TextTag
      kind="file"
      label={label}
      selected={selected}
      ariaLabel={`${path.endsWith("/") ? "Folder" : "File"} ${path}${line === undefined ? "" : ` line ${String(line)}`} in ${project}`}
      tip={tip === null ? null : <span className="font-mono">{tip}</span>}
      detail=""
      data={{ "data-path": path, "data-project": projectId, "data-line": line === undefined ? undefined : String(line) }}
    />
  );
}

/**
 * Another thread: its current name (the label it was inserted with when it is gone); the
 * tooltip is its project and what it is doing.
 */
function ThreadTag({ id, label, selected }: { id: string; label: string; selected: boolean }) {
  const info = useThreadTagInfo(id, label);
  return (
    <TextTag
      kind="thread"
      label={info.name}
      selected={selected}
      ariaLabel={`Thread ${info.name}${info.known ? `, ${info.project}, ${info.status}` : ", not found"}`}
      tip={info.known ? info.project : "Thread not found"}
      detail={info.status}
      data={{ "data-thread": id }}
    />
  );
}

/** A named tag (lib/namedTags.ts: an artifact): what its kind's hook says of it, as a thread's tag looks. */
function NamedTagView({ kind, id, label, selected }: { kind: NamedTagKind; id: string; label: string; selected: boolean }) {
  const info = useNamedTagInfo(kind, id, label);
  return (
    <TextTag
      kind={kind}
      accent={NAMED_ACCENT}
      label={info.name}
      selected={selected}
      ariaLabel={info.ariaLabel}
      tip={info.tip || null}
      detail={info.detail}
      data={{ "data-id": id }}
    />
  );
}

/** A pull request: #N in its state's colour; the tooltip is its title, the repository muted below. */
function PrTag({ slug, number, selected }: { slug: string; number: number; selected: boolean }) {
  const info = usePrTagInfo(slug, number);
  const ref = `${slug}#${String(number)}`;
  return (
    <TextTag
      kind="pr"
      accent={info.accent}
      label={`#${String(number)}`}
      selected={selected}
      ariaLabel={`Pull request ${ref}${info.title ? `, ${info.title}` : ""}`}
      tip={info.title || ref}
      detail={info.title ? ref : ""}
      data={{ "data-slug": slug, "data-number": String(number), "data-state": info.state }}
    />
  );
}

/** The ring of the chip whose comment is being edited. */
const EDITING =
  "data-[editing]:border-[color-mix(in_oklab,var(--chip-accent)_70%,var(--cf-border))] data-[editing]:bg-[color-mix(in_oklab,var(--chip-accent)_20%,transparent)] data-[editing]:ring-2 data-[editing]:ring-[color-mix(in_oklab,var(--chip-accent)_22%,transparent)]";

/**
 * Text quoted from one of Claude's answers: the quote glyph and the comment's first words (the
 * quote's with no comment); the tooltip is the quote, then the comment unless the chip shows it
 * whole. A click scrolls to the quote, paints it and opens the comment popover there (the
 * thread's cite layer), saving the thread's comment open before it; the chip has a ring
 * meanwhile. A token whose body no draft has (pasted from a composer that has sent it) shows
 * dashed and is left out of the message.
 */
function CiteTag({ id, selected }: { id: string; selected: boolean }) {
  const draftKey = useContext(TagDraftContext);
  const c = useCitation(draftKey, id);
  const editing = useEditingCitation(draftKey, id);
  const label = c ? citeChipLabel(c) : "Quote";
  // Controlled throughout (switching between controlled and not warns): shut while editing.
  const [hover, setHover] = useState(false);
  return (
    <Tooltip disableHoverableContent open={hover && !editing} onOpenChange={setHover}>
      <TooltipTrigger asChild>
        <NodeViewWrapper
          as="span"
          data-testid="prompt-tag"
          data-tag-kind="cite"
          data-cite={id}
          data-editing={editing ? "" : undefined}
          role="button"
          aria-label={c ? `Quote: ${c.text}${c.comment ? `. Comment: ${c.comment}` : ""}` : "Quote not found"}
          className={tagClass(selected, cn(TAG_ACCENT.cite, "cursor-pointer", !c && "border-dashed", EDITING))}
          onClick={() => {
            if (c) editChip(draftKey, id);
          }}
        >
          {c?.region ? <CitationPreview region={c.region} size="chip" /> : <QuoteGlyph />}
          <span className="truncate">{label}</span>
        </NodeViewWrapper>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-80 px-2.5 py-1.5 text-body-sm" data-testid="prompt-tag-tooltip">
        {c?.region && <CitationPreview region={c.region} size="large" />}
        <p className="line-clamp-4 whitespace-pre-wrap">{c ? c.text : "This quote is not in the draft any more"}</p>
        {c?.comment && !citeChipShowsComment(c) && <p className="mt-0.5 line-clamp-4 whitespace-pre-wrap text-cf-text-muted">{c.comment}</p>}
      </TooltipContent>
    </Tooltip>
  );
}

/** The node view of a prompt tag (tagNode.ts): an image chip, a skill, a file, a thread, a pull request, a citation or a named tag. */
export function TagView({ node, selected, editor }: NodeViewProps) {
  const tag = tagOf(node.attrs);
  if (isNamedTag(tag)) return <NamedTagView kind={tag.tagKind} id={tag.id} label={tag.name} selected={selected} />;
  switch (tag.tagKind) {
    case "image":
      return <AttachmentChip id={tag.id} label={tag.name} selected={selected} editor={editor} />;
    case "skill":
      return <SkillTag name={tag.name} projectId={tag.projectId} selected={selected} />;
    case "file":
      return <FileTag projectId={tag.projectId} path={tag.path} line={tag.line} selected={selected} />;
    case "thread":
      return <ThreadTag id={tag.id} label={tag.name} selected={selected} />;
    case "pr":
      return <PrTag slug={tag.slug} number={tag.number} selected={selected} />;
    case "cite":
      return <CiteTag id={tag.id} selected={selected} />;
  }
}

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, ChevronDown } from "@cf/icons";
import { Button, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Popover, PopoverContent, PopoverTrigger } from "@cf/ui";
import { view, type DiffSource } from "@cf/view";
import { IconButton } from "./buttons.js";
import type { Look } from "./fileView.js";
import { Layout, LayoutMenu } from "./layout.js";
import { sameSide, sideKey } from "./sides.js";

/** A repository can have thousands, and typing narrows them. */
const MOST = 100;

/** The branches of the project, as they are when the list opens. */
function useRefs(projectId: string): readonly string[] {
  const [refs, setRefs] = useState<readonly string[]>([]);
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      const names: string[] = [];
      for (let after: string | undefined, more = true; more; more = after !== undefined) {
        const part = await view.read("git.branch.list", { project: projectId, ...(after !== undefined && { after }) }, stop);
        if (stop.signal.aborted || !part.ok) return;
        names.push(...part.data.items.map(({ name }) => name));
        after = part.data.next;
        setRefs([...names]);
      }
    })();
    return () => stop.abort();
  }, [projectId]);
  return refs;
}

interface PickerProps {
  projectId: string;
  value: DiffSource;
  name: string;
  /** Says which of the two sides it is. */
  label: string;
  /** The branch that the checkout's one left. */
  mergeBase: string;
  onPick: (side: DiffSource) => void;
}

function Choices({ projectId, value, mergeBase, onPick }: PickerProps) {
  const [query, setQuery] = useState("");
  const refs = useRefs(projectId);
  const typed = query.trim();
  const found = useMemo(() => {
    const wanted = typed.toLowerCase();
    return refs.filter((ref) => ref !== typed && ref.toLowerCase().includes(wanted)).slice(0, MOST);
  }, [refs, typed]);
  const choice = (side: DiffSource, name: string, note?: string) => <CommandItem key={sideKey(side)} value={sideKey(side)} onSelect={() => onPick(side)}>
    <span className="name">{name}</span>{note && <span className="note text-caption-sm">{note}</span>}{sameSide(side, value) && <Check className="picked" aria-label="Chosen" />}
  </CommandItem>;
  return <Command shouldFilter={false}>
    <CommandInput placeholder="Branch, tag or commit" value={query} onValueChange={setQuery} />
    <CommandList>
      <CommandEmpty>No refs match</CommandEmpty>
      {typed ? choice({ kind: "ref", ref: typed }, typed, "use this") : <CommandGroup>
        {choice({ kind: "working-tree" }, "Working tree")}
        {choice({ kind: "index" }, "Staged")}
        {choice({ kind: "merge-base" }, mergeBase, "merge base")}
        {choice({ kind: "ref", ref: "HEAD" }, "HEAD")}
      </CommandGroup>}
      {found.length > 0 && <CommandGroup heading="Refs">{found.map((ref) => choice({ kind: "ref", ref }, ref))}</CommandGroup>}
    </CommandList>
  </Command>;
}

function SidePicker(props: PickerProps) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button variant="outline" size="sm" className="side" aria-label={`${props.label}: ${props.name}`}><span className="name">{props.name}</span><ChevronDown /></Button></PopoverTrigger>
    <PopoverContent className="sides" collisionPadding={8}><Choices {...props} onPick={(side) => { setOpen(false); props.onPick(side); }} /></PopoverContent>
  </Popover>;
}

interface CompareBarProps {
  projectId: string;
  base: DiffSource;
  head: DiffSource;
  names: { base: string; head: string; mergeBase: string };
  wide: boolean;
  look: Look;
  onSides: (base: DiffSource, head: DiffSource) => void;
  /** Leaves the commit that is shown. */
  onAll: (() => void) | undefined;
}

/** What is compared, the old side first, and how it is laid out. */
export function CompareBar({ projectId, base, head, names, wide, look, onSides, onAll }: CompareBarProps) {
  return <div className="bar row">
    <SidePicker label="Old side" projectId={projectId} value={base} name={names.base} mergeBase={names.mergeBase} onPick={(side) => onSides(side, head)} />
    <IconButton icon={ArrowLeft} label="Swap sides" onClick={() => onSides(head, base)} />
    <SidePicker label="New side" projectId={projectId} value={head} name={names.head} mergeBase={names.mergeBase} onPick={(side) => onSides(base, side)} />
    {onAll && <Button variant="ghost" size="xs" className="all" onClick={onAll}><span className="name">All changes</span></Button>}
    <span className="space" />
    {wide ? <Layout look={look} /> : <LayoutMenu look={look} />}
  </div>;
}

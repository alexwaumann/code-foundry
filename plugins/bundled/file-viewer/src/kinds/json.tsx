import { useMemo, useRef, useState } from "react";
import { ChevronRight, FileWarning } from "@cf/icons";
import { Button } from "@cf/ui";
import { useFind } from "@cf/view";
import { allNodes, hasComments, opening, parseJson, pathTo, rowText, shown, type Json, type JsonNode } from "../json.js";
import { State } from "../states.js";
import { plural } from "../table.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

/** How many members of one object or list show at a time. */
const STEP = 200;

/** A value to open the tree down to. Another object is another request, also for the same value. */
interface Goal { path: readonly number[] }

/** The members that show with the one at `at` among them. */
const around = (at: number): [number, number] => [at - at % STEP, at - at % STEP + STEP];

/** A value and what is in it. `bare`: only what is in it, for the top of a tree, which the app's tree draws so too. */
export function Node({ name, value, path = [], index = false, bare = false, opens, goal }: { name: string; value: Json; path?: readonly number[]; index?: boolean; bare?: boolean; opens?: ReadonlySet<Json>; goal?: Goal | undefined }) {
  const wanted = goal?.path[path.length];
  const [opened, setOpened] = useState(bare || !!opens?.has(value) || wanted !== undefined);
  const [[from, to], setRange] = useState(() => around(wanted ?? 0));
  const [followed, setFollowed] = useState(goal);
  if (goal !== followed) {
    setFollowed(goal);
    if (wanted !== undefined) {
      setOpened(true);
      if (wanted < from || wanted >= to) setRange(around(wanted));
    }
  }
  // A list's places are muted, an object's keys in a colour of their own.
  const label = name && <span className={index ? "json-index" : "json-name"}>{name}</span>;
  const at = path.join(".");
  if ("text" in value) return <li className="json-leaf" data-at={at}>{label}{label && <span className="json-colon"> : </span>}<span className={"json-" + value.kind}>{shown(value)}</span></li>;
  const { members } = value;
  const inside = <ul>
    {from > 0 && <li><Button size="xs" variant="ghost" onClick={() => setRange([Math.max(0, from - STEP), to])}>Show earlier ({from})</Button></li>}
    {members.slice(from, to).map((member, k) => {
      // By place: an object can have a key twice.
      const i = from + k;
      const [name, value] = Array.isArray(member) ? member : [String(i), member];
      return <Node key={i} name={name} value={value} path={[...path, i]} index={!Array.isArray(member)} opens={opens} goal={wanted === i ? goal : undefined} />;
    })}
    {members.length > to && <li><Button size="xs" variant="ghost" onClick={() => setRange([from, to + STEP])}>Show more ({members.length - to})</Button></li>}
  </ul>;
  if (bare) return <li className="json-top" data-at={at}>{inside}</li>;
  return <li>
    <button className="json-node" data-at={at} aria-expanded={opened} onClick={() => setOpened(!opened)}><ChevronRight />{label}{label && " "}<span className="json-size">{shown(value)}</span></button>
    {opened && inside}
  </li>;
}

/** The tree draws what is open. ⌘F finds in all of it, and opens the way to what it found. */
function Values({ value }: { value: Json }) {
  const list = useRef<HTMLUListElement>(null);
  const nodes = useRef<{ of: Json; all: JsonNode[] }>(undefined);
  const [goal, setGoal] = useState<Goal>();
  // The top level open, as the app's Tree opens a file.
  const opens = useMemo(() => opening(value, 0, 400), [value]);
  const all = () => {
    if (nodes.current?.of !== value) nodes.current = { of: value, all: allNodes(value) };
    return nodes.current.all;
  };
  useFind(list, {
    texts: () => all().map(rowText),
    element: (index) => list.current?.querySelector(`[data-at="${pathTo(all(), index).join(".")}"]`),
    reveal: (index) => setGoal({ path: pathTo(all(), index) }),
  });
  return <ul ref={list} className="json"><Node name="" value={value} bare opens={opens} goal={goal} /></ul>;
}

let last: { text: string; path: string; parsed: { value: Json } | { error: string } } | undefined;
/** The file's value, read once for the body and the header. */
function parsedOf(text: string, path: string) {
  if (last?.text === text && last.path === path) return last.parsed;
  let parsed;
  try { parsed = { value: parseJson(text, hasComments(path)) }; } catch (e) { parsed = { error: e instanceof Error ? e.message : String(e) }; }
  last = { text, path, parsed };
  return parsed;
}

function Tree({ file, content, onSource }: BodyProps) {
  const parsed = parsedOf(content.text, file.path);
  if ("error" in parsed) return <State icon={FileWarning} title={content.whole ? "Not valid JSON" : "Too large to show as a tree"} detail={content.whole ? parsed.error : ""}>
    <Button size="sm" variant="outline" onClick={onSource}>Show source</Button>
  </State>;
  return <Values value={parsed.value} />;
}

export const json: Kind = {
  id: "json", look: "Tree", read: "text", shows: endsIn("json"), Body: Tree,
  meta: ({ text, whole }, file) => {
    const parsed = whole ? parsedOf(text, file.path) : null;
    if (!parsed || "error" in parsed) return parsed ? "Invalid" : "";
    const { value } = parsed;
    return value.kind === "object" ? plural(value.members.length, "key") : value.kind === "list" ? plural(value.members.length, "item") : value.kind;
  },
};

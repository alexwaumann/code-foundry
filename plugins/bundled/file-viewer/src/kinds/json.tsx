import { useMemo, useState } from "react";
import { ChevronRight, FileWarning } from "@cf/icons";
import { Button } from "@cf/ui";
import { State } from "../states.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

/** How many members of one object or list show at a time. */
const STEP = 200;

function Value({ value }: { value: unknown }) {
  return <span className={"json-" + (value === null ? "null" : typeof value)}>{JSON.stringify(value)}</span>;
}

function Node({ name, value, open = false }: { name: string; value: unknown; open?: boolean }) {
  const [opened, setOpened] = useState(open);
  const [count, setCount] = useState(STEP);
  const label = name && <span className="json-name">{name}: </span>;
  if (value === null || typeof value !== "object") return <li>{label}<Value value={value} /></li>;
  const members = Object.entries(value);
  const size = Array.isArray(value) ? `[${members.length}]` : `{${members.length}}`;
  return <li>
    <button className="json-node" aria-expanded={opened} onClick={() => setOpened(!opened)}><ChevronRight />{label}{" "}<span className="json-size">{size}</span></button>
    {opened && <ul>
      {members.slice(0, count).map(([key, member]) => <Node key={key} name={key} value={member} />)}
      {members.length > count && <li><Button size="xs" variant="ghost" onClick={() => setCount(count + STEP)}>Show more ({members.length - count})</Button></li>}
    </ul>}
  </li>;
}

function Tree({ content, onSource }: BodyProps) {
  const parsed = useMemo(() => {
    try { return { value: JSON.parse(content.text) as unknown }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  }, [content.text]);
  if ("error" in parsed) return <State icon={FileWarning} title={content.whole ? "Not valid JSON" : "Too large to show as a tree"} detail={content.whole ? parsed.error : ""}>
    <Button size="sm" variant="outline" onClick={onSource}>Show source</Button>
  </State>;
  return <ul className="json text-code"><Node name="" value={parsed.value} open /></ul>;
}

export const json: Kind = { id: "json", look: "Tree", read: "text", shows: endsIn("json"), Body: Tree };

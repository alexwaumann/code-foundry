import { useMemo, useState } from "react";
import { ChevronRight, FileWarning } from "@cf/icons";
import { Button } from "@cf/ui";
import { hasComments, parseJson, type Json } from "../json.js";
import { State } from "../states.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

/** How many members of one object or list show at a time. */
const STEP = 200;

function Node({ name, value, open = false }: { name: string; value: Json; open?: boolean }) {
  const [opened, setOpened] = useState(open);
  const [count, setCount] = useState(STEP);
  const label = name && <span className="json-name">{name}: </span>;
  if ("text" in value) return <li>{label}<span className={"json-" + value.kind}>{value.kind === "string" ? JSON.stringify(JSON.parse(value.text)) : value.text}</span></li>;
  const { members } = value;
  const size = value.kind === "list" ? `[${members.length}]` : `{${members.length}}`;
  return <li>
    <button className="json-node" aria-expanded={opened} onClick={() => setOpened(!opened)}><ChevronRight />{label}<span className="json-size">{size}</span></button>
    {opened && <ul>
      {/* By place: an object can have a key twice. */}
      {members.slice(0, count).map((member, i) => Array.isArray(member) ? <Node key={i} name={member[0]} value={member[1]} /> : <Node key={i} name={String(i)} value={member} />)}
      {members.length > count && <li><Button size="xs" variant="ghost" onClick={() => setCount(count + STEP)}>Show more ({members.length - count})</Button></li>}
    </ul>}
  </li>;
}

function Tree({ file, content, onSource }: BodyProps) {
  const parsed = useMemo(() => {
    try { return { value: parseJson(content.text, hasComments(file.path)) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  }, [content.text, file.path]);
  if ("error" in parsed) return <State icon={FileWarning} title={content.whole ? "Not valid JSON" : "Too large to show as a tree"} detail={content.whole ? parsed.error : ""}>
    <Button size="sm" variant="outline" onClick={onSource}>Show source</Button>
  </State>;
  return <ul className="json text-code"><Node name="" value={parsed.value} open /></ul>;
}

export const json: Kind = { id: "json", look: "Tree", read: "text", shows: endsIn("json"), Body: Tree };

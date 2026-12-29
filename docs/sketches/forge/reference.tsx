import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  Download,
  FileText,
  History,
  Pencil,
  Play,
  Plus,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import { PaneHeader } from "@/components/window/PaneHeader";
import { cn } from "@/lib/utils";
import { download, get, go, saveCopy, set, tell, travel, useDemo, type Edit, type Edits } from "./demo";
import { Field, Menu } from "./controls";

const source = JSON.parse(document.getElementById("reference")!.textContent!) as string;
const sections = source.trim().split(/^## /m);
const intro = sections.shift()!.trim();
const builtIn = sections.map((section) => {
  const [first, ...lines] = section.split("\n");
  const [id, status, title] = first!.split(" · ") as [string, Edit["status"], string];
  const original: Edit = {
    status,
    body: lines.join("\n").trim(),
    at: "2026-12-29",
    note: status === "Accepted" ? "User direction for this exploration" : "Initial design proposal",
  };
  return { id, title, original };
});
type RecordItem = (typeof builtIn)[number];

function versions(r: RecordItem, edits: Edits) {
  return [r.original, ...(edits[r.id] ?? [])];
}
function last(r: RecordItem, edits: Edits) {
  return edits[r.id]?.at(-1) ?? r.original;
}
function markdown(records: RecordItem[], edits: Edits) {
  return (
    intro +
    "\n\n" +
    records
      .map((r) => {
        const all = versions(r, edits);
        const v = last(r, edits);
        const live = all.filter((k) => k.status === "Accepted").at(-1);
        const versionsNote = live && live !== v ? " · v" + (all.indexOf(live) + 1) + " remains in force" : "";
        const entry = (e: Edit) => "v" + (all.indexOf(e) + 1) + " · " + e.at + " · " + e.status + " · " + e.note + "\n\n" + e.body;
        return (
          "## " +
          r.id +
          " · " +
          v.status +
          " · " +
          r.title +
          "\n\n" +
          entry(v).replace(" · " + v.note + "\n", " · " + v.note + versionsNote + "\n") +
          all
            .slice(0, -1)
            .reverse()
            .map((e) => "\n\n### Previous revision\n\n" + entry(e))
            .join("")
        );
      })
      .join("\n\n") +
    "\n"
  );
}
function Prose({ body }: { body: string }) {
  return (
    <div className="prose text-body">
      {body.split(/\n\s*\n/).map((s, i) =>
        s.startsWith("### ") ? (
          <h3 key={i} className="text-label">
            {s.slice(4)}
          </h3>
        ) : s.startsWith("- ") ? (
          <ul key={i}>
            {s
              .slice(2)
              .split("\n- ")
              .map((v, j) => (
                <li key={j}>{v}</li>
              ))}
          </ul>
        ) : (
          <p key={i}>{s}</p>
        ),
      )}
    </div>
  );
}
function Tag({ status }: { status: Edit["status"] }) {
  return status === "Accepted" ? (
    <span className="meta text-cf-success-text">
      <CircleCheck />
      Accepted
    </span>
  ) : (
    <span className="meta text-cf-warning-text">
      <CircleDashed />
      Proposed
    </span>
  );
}
function Entry({ r }: { r: RecordItem }) {
  const edits = useDemo((s) => s.edits);
  const all = versions(r, edits);
  const v = last(r, edits);
  const [editing, edit] = useState<"accept" | "propose" | null>(null);
  const [text, write] = useState(v.body);
  const [note, reason] = useState("");
  const live = all.filter((x) => x.status === "Accepted").at(-1);
  const [history, expand] = useState(false);
  const [selected, select] = useState<number | null>(null);
  const n = selected ?? all.length - 1;
  const shown = all[n]!;
  const prior = n !== all.length - 1;
  function cancel() {
    edit(null);
    write(v.body);
    reason("");
  }
  function commit() {
    const update: Edit = {
      body: text.trim(),
      status: editing === "accept" ? "Accepted" : "Proposed",
      note: note.trim() || "Accepted as written",
      at: new Date().toISOString(),
    };
    set({ edits: { ...edits, [r.id]: [...(edits[r.id] ?? []), update] } });
    edit(null);
    reason("");
    select(null);
    expand(false);
    tell(r.id + " · " + update.status + (get().saved ? " locally" : " for this session"));
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <span>{r.id}</span>
        <Tag status={shown.status} />
        <span>· v{n + 1}</span>
        <span>· {shown.at.slice(0, 10)}</span>
        {all.length > 1 && (
          <Button variant="ghost" className="ml-auto" size="xs" onClick={() => expand(!history)}>
            <History />
            Revisions <ChevronDown />
          </Button>
        )}
      </div>
      {history && (
        <div className="surface">
          {all
            .map((ver, i) => (
              <button
                className={cn("line-button", i === n && "bg-cf-control-hover")}
                key={i}
                onClick={() => {
                  cancel();
                  select(i);
                  expand(false);
                }}
              >
                <span>v{i + 1}</span>
                <Tag status={ver.status} />
                <span className="truncate">{ver.note}</span>
                {ver === live && <span className="ml-auto whitespace-nowrap text-caption-sm">In force</span>}
              </button>
            ))
            .reverse()}
        </div>
      )}
      <h1>{r.title}</h1>
      <p className="text-caption">{shown.note}</p>
      {prior && (
        <div className="notice-inline">
          Earlier revision{" "}
          <Button variant="outline" size="xs" onClick={() => select(null)}>
            Return to v{all.length}
          </Button>
        </div>
      )}
      {live && live !== v && !prior && (
        <div className="notice-inline">
          v{all.indexOf(live) + 1} stays in force while this revision is proposed.
          <Button size="xs" variant="outline" onClick={() => select(all.indexOf(live))}>
            Read accepted text
          </Button>
        </div>
      )}
      {!prior && !editing && (
        <div className="buttons">
          <Button variant="outline" size="sm" onClick={() => edit("propose")}>
            <Pencil />
            Propose revision
          </Button>
          {v.status === "Proposed" && (
            <Button variant="outline" size="sm" onClick={() => edit("accept")}>
              <Check />
              Accept…
            </Button>
          )}
        </div>
      )}
      {editing && (
        <div className="composer-edit surface">
          {editing === "propose" ? (
            <Field label="New proposal">
              <Textarea rows={11} value={text} onChange={(e) => write(e.target.value)} />
            </Field>
          ) : (
            <p className="text-body-sm">
              Accept this design locally? This records your choice for the next handoff. It won’t run any work.
            </p>
          )}
          <Field label={editing === "propose" ? "What changed and why?" : "Decision note (optional)"}>
            <Input value={note} onChange={(e) => reason(e.target.value)} />
          </Field>
          <div className="buttons">
            <Button size="sm" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={commit}
              disabled={!text.trim() || (editing === "propose" && (!note.trim() || text.trim() === v.body))}
            >
              {editing === "propose" ? "Save proposal" : "Confirm acceptance"}
            </Button>
          </div>
        </div>
      )}
      {editing !== "propose" && <Prose body={shown.body} />}
    </>
  );
}

function NewRecord({ onSave, onCancel }: { onSave: (id: string) => void; onCancel: () => void }) {
  const [title, name] = useState("");
  const [body, write] = useState("");
  const [note, reason] = useState("");
  function submit() {
    const { additions } = get();
    const id = "F" + String(builtIn.length + additions.length + 1).padStart(2, "0");
    const original: Edit = { status: "Proposed", note: note.trim(), body: body.trim(), at: new Date().toISOString() };
    set({ additions: [...additions, { id, title: title.trim(), original }] });
    onSave(id);
  }
  return (
    <>
      <Tag status="Proposed" />
      <h1>Propose a design decision</h1>
      <div className="composer-edit">
        <Field label="Title">
          <Input maxLength={120} value={title} onChange={(e) => name(e.target.value)} />
        </Field>
        <Field label="Why this matters">
          <Input value={note} onChange={(e) => reason(e.target.value)} />
        </Field>
        <Field label="Proposed behavior and how to check it">
          <Textarea rows={10} value={body} onChange={(e) => write(e.target.value)} />
        </Field>
        <div className="buttons">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" disabled={!title.trim() || !note.trim() || !body.trim()} onClick={submit}>
            Save proposal
          </Button>
        </div>
      </div>
    </>
  );
}
export function Reference() {
  const { edits, saved, past, additions, page } = useDemo();
  const records = [...builtIn, ...additions];
  const [choice, choose] = useState<"All" | "Accepted" | "Proposed">("All");
  const [search, query] = useState("");
  const id = page.id;
  function pick(id: string) {
    set({ page: { view: "design", id } });
  }
  const selected = records.find((r) => r.id === id);
  const filtered = records.filter((r) => {
    const v = last(r, edits);
    return (
      (choice === "All" || choice === v.status) &&
      [r.id, r.title, v.body, v.note].join(" ").toLowerCase().includes(search.toLowerCase().trim())
    );
  });
  const index = filtered.findIndex((r) => r.id === id);
  const n = records.filter((r) => last(r, edits).status === "Accepted").length;
  function back() {
    if (past.length) travel(true);
    else go("thread", "workspace");
  }
  return (
    <main className="window-pane">
      <PaneHeader className="gap-2 px-3">
        <BookOpen className="size-4 text-cf-text-muted" />
        <span className="truncate text-label">Forge · Design decisions</span>
        <span className="ml-auto text-caption-sm wide">{saved ? "Saved locally" : "Session only"}</span>
        <Button variant="ghost" size="xs" aria-label="Propose decision" onClick={() => pick("new")}>
          <Plus />
          <span className="wide">Propose decision</span>
        </Button>
        <Menu
          label="Export reference"
          className="text-cf-text"
          options={[
            { label: "Download Markdown", icon: FileText, run: () => download("Forge decisions.md", markdown(records, edits)) },
            { label: "Save interactive copy", icon: Download, run: saveCopy },
          ]}
        >
          <Download />
          Export
          <ChevronDown />
        </Menu>
      </PaneHeader>
      <div className="reference" data-open={!!id}>
        <nav aria-label="Decision index">
          <button className={cn("reference-index", !selected && id !== "new" && "picked")} onClick={() => pick("intro")}>
            <BookOpen />
            Start here
          </button>
          <div className="relative">
            <Input
              aria-label="Search design decisions"
              className="pl-7"
              value={search}
              onChange={(e) => query(e.target.value)}
              placeholder="Search decisions…"
            />
            <Search className="absolute left-2 top-2 size-4 text-cf-icon-muted" />
          </div>
          <SegmentedTabs
            label="Decision status"
            value={choice}
            onChange={choose}
            items={[
              { id: "All", label: "All" },
              { id: "Accepted", label: "Accepted" },
              { id: "Proposed", label: "Proposed" },
            ]}
          />
          <div className="record-list">
            {filtered.map((r) => (
              <button key={r.id} className={cn("reference-index", id === r.id && "picked")} onClick={() => pick(r.id)}>
                <span className="text-caption-sm">{r.id}</span>
                <span>{r.title}</span>
                {last(r, edits).status === "Accepted" ? (
                  <CircleCheck aria-label="Accepted" className="text-cf-success-text" />
                ) : (
                  <CircleDashed aria-label="Proposed" className="text-cf-warning-text" />
                )}
              </button>
            ))}
            {!filtered.length && <div className="p-2 text-caption">No matching decisions.</div>}
          </div>
        </nav>
        <div className="page-scroll" key={id}>
          <article className="record">
            <button className="back-index text-caption" onClick={() => pick("")}>
              <ArrowLeft className="size-4" />
              All decisions
            </button>
            {id === "new" ? (
              <NewRecord
                onSave={(id) => {
                  query("");
                  choose("All");
                  pick(id);
                }}
                onCancel={() => pick("")}
              />
            ) : selected ? (
              <Entry r={selected} />
            ) : (
              <>
                <div className="flex flex-wrap gap-3 text-caption">
                  <span className="meta text-cf-success-text">
                    <CircleCheck />
                    {n} accepted
                  </span>
                  <span className="meta text-cf-warning-text">
                    <CircleDashed />
                    {records.length - n} proposed
                  </span>
                </div>
                <h1>From planning to managing agents</h1>
                <Prose body={intro.slice(intro.indexOf("\n") + 1).trim()} />
                <div className="buttons">
                  <Button size="sm" onClick={() => pick("F01")}>
                    Read the decisions
                    <ChevronRight />
                  </Button>
                  <Button size="sm" variant="outline" onClick={back}>
                    <Play />
                    Return to the demo
                  </Button>
                </div>
                <div className="reference-shortcuts">
                  {["F05", "F06", "F10", "F13", "F14", "F15"].map((code) => (
                    <button key={code} className="line-button" onClick={() => pick(code)}>
                      <span className="text-caption-sm">{code}</span>
                      {records.find((r) => r.id === code)!.title}
                      <ChevronRight className="ml-auto size-4" />
                    </button>
                  ))}
                </div>
              </>
            )}
            {selected && (
              <div className="ref-pager">
                <Button variant="ghost" size="sm" disabled={index < 1} onClick={() => pick(filtered[index - 1]!.id)}>
                  <ArrowLeft />
                  Previous
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={index < 0 || index >= filtered.length - 1}
                  onClick={() => pick(filtered[index + 1]!.id)}
                >
                  Next
                  <ArrowRight />
                </Button>
              </div>
            )}
          </article>
        </div>
      </div>
    </main>
  );
}

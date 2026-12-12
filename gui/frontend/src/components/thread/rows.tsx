import { memo, useContext, useMemo, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Bot,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  CornerDownRight,
  FilePen,
  FilePlus,
  FileText,
  FoldVertical,
  Globe,
  Info,
  Lightbulb,
  List,
  ListTodo,
  MessageCircleQuestionMark,
  Plug,
  Search,
  ShieldAlert,
  SquareChevronRight,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { AgentRunView } from "@/api/agents";
import type { DeliveryView, ThreadItemView, ToolCallView, WakeView } from "@/api/thread";
import { CopyIcon } from "@/components/copy/CopyButton";
import { StatusCircle } from "@/components/status/StatusCircle";
import { Tip } from "@/components/ui/tooltip";
import { agentElapsedMs, agentName, parseAgentNote } from "@/lib/agents";
import { useNow, useNowSelect } from "@/lib/clock";
import { formatAge, formatDuration, type DurationUnits } from "@/lib/duration";
import { parseCreatedByNote } from "@/lib/lineage";
import { ROW_STAGGER_MS } from "@/lib/shimmer";
import { sentTime } from "@/lib/format";
import { canonicalModelName } from "@/lib/models";
import { questionsOf } from "@/lib/threadRequest";
import { useCopied } from "@/lib/useCopied";
import { wakeLines, type WakeLine, type WakeTone } from "@/lib/wake";
import { groupLabel, turnCostLabel, type StripStep, type TimelineRow, type WorkNode } from "@/lib/threadTimeline";
import { agentReport, parseObject, splitPath, str, toolFileTarget, toolSummary, tookText, type Tense } from "@/lib/toolSummary";

import { useAgentRunOfCall, useAgentRunOfNote } from "@/stores/agents";
import { useNoteCreator } from "@/stores/lineage";
import { useModelChoices } from "@/stores/settings";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { getThreadItems, setRowExpanded, setTurnFolded, useRowExpanded, useThreadItem, useThreadStore } from "@/stores/thread";
import { StreamingMarkdown, ThreadMarkdown } from "./Code";
import { CodeRunContext } from "./codeContext";
import { KeepRowContext, TextMarkdownContext, useThreadCtx } from "./context";
import { LineageNote } from "./LineageNote";
import { QueuedTag } from "./QueuedTag";
import { SetupRow } from "./SetupRow";
import { Shimmer } from "./Shimmer";
import { AgentOpen } from "./AgentOpen";
import { ForkFromHereButton } from "./ForkFromHere";
import { useForkFromTurn } from "./forkFromTurn";
import { HtmlRow } from "./InlineHtml";
import { ThemeCardRow } from "./ThemeCard";
import { ToolPathChip } from "./PathChip";
import { AgentReport, ToolDetail } from "./ToolDetail";
import { GutterCopy } from "./GutterCopy";
import { useTurnActive } from "./turnActivity";
import { UserBubble } from "./UserBubble";
import { WorkerCardRow } from "./WorkerCard";
import { FromRow } from "./FromRow";
import { PeerLineRow } from "./PeerLine";
import { openThread } from "@/stores/openThread";

/** A ticking or whole-second time: "12s", "1m 4s", "1h 5m". */
const ELAPSED: DurationUnits = { hours: true, minutes: true, seconds: true };

const TOOL_ICONS: Readonly<Record<string, LucideIcon>> = {
  Bash: SquareTerminal,
  Read: FileText,
  Edit: FilePen,
  MultiEdit: FilePen,
  NotebookEdit: FilePen,
  Write: FilePlus,
  Grep: Search,
  Glob: Search,
  LS: Search,
  Agent: Bot,
  Task: Bot,
  WebFetch: Globe,
  WebSearch: Search,
  TodoWrite: ListTodo,
};

function toolIcon(name: string): LucideIcon {
  return TOOL_ICONS[name] ?? (name.startsWith("mcp__") ? Plug : Wrench);
}

/**
 * One work-log row (24px): a muted icon, a label, meta on the right, and a chevron when it
 * expands. A button when it expands, else a plain row.
 */
function Row({
  icon: Icon,
  iconClassName,
  iconLabel,
  label,
  meta,
  expanded,
  onToggle,
  testId,
  data,
}: {
  icon: LucideIcon;
  /** The icon's own classes (a running row's sky tint). */
  iconClassName?: string;
  /** The icon's accessible name ("Running"); without one the icon is decoration. */
  iconLabel?: string;
  label: ReactNode;
  meta?: ReactNode;
  /** undefined: the row does not expand. */
  expanded?: boolean;
  onToggle?: () => void;
  testId: string;
  data?: Record<string, string | undefined>;
}) {
  const body = (
    <>
      <span className="ico">
        {iconLabel ? <Icon className={iconClassName} role="img" aria-label={iconLabel} /> : <Icon className={iconClassName} aria-hidden />}
      </span>
      <span className="lbl">{label}</span>
      {meta && <span className="meta">{meta}</span>}
      {expanded === undefined ? <span className="nochev" /> : <ChevronRight className="chev" aria-hidden />}
    </>
  );
  if (expanded === undefined) {
    return (
      <div className="row" data-testid={testId} {...data}>
        {body}
      </div>
    );
  }
  return (
    <button type="button" className="row" aria-expanded={expanded} data-testid={testId} onClick={onToggle} {...data}>
      {body}
    </button>
  );
}

/** Whether a row is open, with its toggle (the user's choice per thread, else `fallback`). */
function useToggle(rowKey: string, fallback: boolean): [boolean, () => void] {
  const { threadId } = useThreadCtx();
  const open = useRowExpanded(threadId, rowKey, fallback);
  return [
    open,
    () => {
      setRowExpanded(threadId, rowKey, !open);
    },
  ];
}

function durationOf(it: { createdAtMs: number | null; updatedAtMs: number | null }): number | undefined {
  return it.createdAtMs !== null && it.updatedAtMs !== null ? it.updatedAtMs - it.createdAtMs : undefined;
}

/**
 * A tool call's label: verb, then the target (bold, or mono for commands and patterns), then
 * muted detail. A file tool's target and directory are one path chip opening the file (at a
 * Read's offset, an edit's first changed line); the verb and the rest still toggle the row.
 */
function ToolLabel({ t, tense, cwd }: { t: ToolCallView; tense: Tense; cwd: string }) {
  const s = toolSummary(t, { tense, cwd });
  const file = s.target ? toolFileTarget(t) : null;
  const target =
    s.target && (s.targetStyle === "mono" ? <span className="mono cmd">{s.target}</span> : s.targetStyle === "bold" ? <b>{s.target}</b> : <span>{s.target}</span>);
  const detail = s.detail && <span className={s.detailMono ? "mono text-cf-text-muted" : "text-cf-text-muted"}>{s.detail}</span>;
  return (
    <>
      {s.verb}{" "}
      {file ? (
        <ToolPathChip path={file.path} line={file.line}>
          {target}
          {detail && <> {detail}</>}
        </ToolPathChip>
      ) : (
        <>
          {target}
          {detail && <> {detail}</>}
        </>
      )}
    </>
  );
}

/** File edits: while one waits for permission its diff shows, so the user sees what they allow. */
const EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** A running row's icon: the tool's own, in the info tone, named "Running" (docs/notes/running-rows.md). */
function runningLook(running: boolean): { iconClassName?: string; iconLabel?: string } {
  return running ? { iconClassName: "t-sky", iconLabel: "Running" } : {};
}

/**
 * A running row's label, shimmering. Its band starts ROW_STAGGER_MS after the item above it
 * in the log, so tools running in parallel (consecutive items) read as one wave down.
 */
function RowShimmer({ ordinal, children }: { ordinal: number; children: ReactNode }) {
  return (
    <Shimmer kind="row" offsetMs={ordinal * ROW_STAGGER_MS}>
      {children}
    </Shimmer>
  );
}

/** A run's elapsed time, live (1 s clock) while it runs. */
function AgentElapsed({ run }: { run: AgentRunView }) {
  const now = useNow(1000);
  const ms = agentElapsedMs(run, now);
  return ms === null ? null : <span data-testid="thread-agent-elapsed">{formatDuration(ms, ELAPSED)}</span>;
}

/**
 * An Agent call's meta from its run: a "background" chip; while running, the activity
 * after a "·" and the live elapsed time; a failed run's "failed" chip; else the call's own
 * meta ("4 tools · 41s"), or the run's duration when the call has none. That it runs is the
 * row's (its tinted icon and shimmering label), not the meta's.
 */
function AgentMeta({ run, fallback }: { run: AgentRunView; fallback: string }) {
  const running = run.status === "running";
  const ended = agentElapsedMs(run, 0);
  return (
    <>
      {run.background && (
        <span className="chip bg" data-testid="thread-agent-bg">
          background
        </span>
      )}
      {running && run.activity && (
        <span className="act" data-testid="thread-agent-activity">
          {run.activity}
        </span>
      )}
      {run.status === "failed" && (
        <span className="chip fail" data-testid="thread-agent-failed">
          failed
        </span>
      )}
      {running ? <AgentElapsed run={run} /> : fallback ? <span>{fallback}</span> : ended !== null && <span>{formatDuration(ended, ELAPSED)}</span>}
    </>
  );
}

function approvalLabel(decision: string) {
  return decision === "allow_session" ? "allowed for session" : "allowed once";
}

/**
 * A tool call: its row, and when open its detail. Open by default: a file edit waiting for
 * permission. An Agent call stays one line: it never opens by itself, and while its run
 * works it has nothing to open (the run's work is in the subagent view, Open ›, never
 * under the row); once ended it opens to the report the run handed back.
 */
const ToolRow = memo(function ToolRow({ node }: { node: Extract<WorkNode, { type: "tool" }> }) {
  const { threadId, cwd } = useThreadCtx();
  const item = useThreadItem(threadId, node.id);
  const perm = useThreadItem(threadId, node.permissionId);
  const t = item?.kind === "tool" ? item : null;
  const agent = node.name === "Agent" || node.name === "Task";
  // The run the daemon follows for this Agent call (docs/notes/agents-1-daemon.md); a
  // background call's item stays running until the run ends.
  const run = useAgentRunOfCall(threadId, agent ? node.id : "");
  const request = perm?.kind === "permission" ? perm.request : null;
  const waiting = request?.state === "pending";
  const [open, toggle] = useToggle(node.key, waiting && EDIT_TOOLS.has(node.name));
  if (!t) return null;
  const tense: Tense = waiting ? "pending" : t.status === "running" ? "running" : "done";
  const s = toolSummary(t, { tense, durationMs: durationOf(t), cwd });
  const denied = request?.state === "denied";
  // An Agent call's only detail is its report, once the call and its run have ended.
  const report = agent && !waiting && t.status !== "running" && run?.status !== "running" ? agentReport(t) : "";
  const expandable = agent ? report !== "" : !waiting || EDIT_TOOLS.has(t.name);
  const meta = waiting ? (
    <span className="t-amber" data-testid="thread-waiting">
      waiting for you
    </span>
  ) : run ? (
    <AgentMeta run={run} fallback={s.meta} />
  ) : (
    <>
      {request?.state === "allowed" && <span className="chip ok">{approvalLabel(request.decision)}</span>}
      {denied && <span className="chip fail">denied</span>}
      {s.chip && !denied && <span className={`chip ${s.chip.tone}`}>{s.chip.text}</span>}
      {(s.added > 0 || s.removed > 0) && (
        <span>
          {s.added > 0 && <span className="add">+{s.added}</span>}
          {s.removed > 0 && <span className="del">{s.added > 0 ? " " : ""}−{s.removed}</span>}
        </span>
      )}
      {s.meta && <span>{s.meta}</span>}
    </>
  );
  // A thread's own run opens in the read-only subagent view; a nested one (spawned by
  // another run) has nothing to show there.
  const openable = run !== undefined && run.spawnDepth <= 1;
  // Running (also while the daemon keeps a background Agent call's item running): the
  // tool's icon in the info tone and its label shimmering, no mark of its own.
  const running = !waiting && (t.status === "running" || run?.status === "running");
  const label = <ToolLabel t={t} tense={tense} cwd={cwd} />;
  return (
    <div className={openable ? "agent-host" : undefined} data-tool={t.name} data-status={t.status}>
      <Row
        icon={toolIcon(t.name)}
        {...runningLook(running)}
        label={running ? <RowShimmer ordinal={t.ordinal}>{label}</RowShimmer> : label}
        meta={meta}
        expanded={expandable ? open : undefined}
        onToggle={toggle}
        testId="thread-tool"
        data={{ "data-waiting": waiting ? "true" : undefined, "data-running": running ? "true" : undefined }}
      />
      {openable && <AgentOpen threadId={threadId} runId={run.id} name={agentName(run)} />}
      {open &&
        expandable &&
        (agent ? (
          <AgentReport text={report} />
        ) : (
          <div className="detail">
            {request && request.state !== "allowed" && request.message && <p className="mb-1 text-caption">{request.message}</p>}
            <ToolDetail t={t} cwd={cwd} />
          </div>
        ))}
    </div>
  );
});

/** Base names of a group's files and patterns, for its meta ("poller.go, poller_test.go, gh/client.go"). */
function useGroupTargets(ids: readonly string[]): string[] {
  const { threadId } = useThreadCtx();
  return useThreadStore(
    useShallow((s) => {
      const log = s.logs[threadId];
      return ids.flatMap((id) => {
        const it = log?.byId[id];
        if (it?.kind !== "tool" || it.name !== "Read") return [];
        const { base } = splitPath(str(parseObject(it.inputJson), "file_path"));
        return base ? [base] : [];
      });
    }),
  );
}

/** Consecutive reads and searches as one row ("Read 3 files, searched code 2 times"); open: their rows. */
const GroupRow = memo(function GroupRow({ node }: { node: Extract<WorkNode, { type: "group" }> }) {
  const [open, toggle] = useToggle(node.key, false);
  const targets = useGroupTargets(node.ids);
  return (
    <div>
      <Row
        icon={node.names[0] === "Read" ? FileText : Search}
        label={groupLabel(node.names)}
        meta={!open && targets.length > 0 ? <span className="max-w-72 truncate">{targets.join(", ")}</span> : undefined}
        expanded={open}
        onToggle={toggle}
        testId="thread-group"
      />
      {open && (
        <div className="members">
          {node.ids.map((id, i) => (
            <ToolRow key={id} node={{ type: "tool", key: id, id, name: node.names[i] ?? "", permissionId: "", children: [] }} />
          ))}
        </div>
      )}
    </div>
  );
});

/** Thinking (one or more consecutive items): "Thought for 9s"; open, its text when Claude streamed any. */
const ThinkingRow = memo(function ThinkingRow({ node }: { node: Extract<WorkNode, { type: "thinking" }> }) {
  const { threadId } = useThreadCtx();
  const [open, toggle] = useToggle(node.key, false);
  const info = useThreadStore(
    useShallow((s) => {
      const log = s.logs[threadId];
      const its = node.ids.flatMap((id) => (log?.byId[id] ? [log.byId[id]] : []));
      const text = its.map((it) => (it.kind === "thinking" ? it.text : "")).filter(Boolean).join("\n\n");
      const start = its[0]?.createdAtMs ?? null;
      const end = its[its.length - 1]?.updatedAtMs ?? null;
      return { text, streaming: its.some((it) => it.streaming), ms: start !== null && end !== null ? end - start : 0 };
    }),
  );
  const label = info.streaming ? "Thinking…" : info.ms >= 1000 ? `Thought for ${formatDuration(info.ms, ELAPSED)}` : "Thought";
  return (
    <div>
      <Row icon={Lightbulb} label={label} expanded={info.text ? open : undefined} onToggle={toggle} testId="thread-thinking" />
      {open && info.text && <div className="detail text-caption leading-relaxed whitespace-pre-wrap italic selectable">{info.text}</div>}
    </div>
  );
});

/** The text of a thread's text items (`ids` joined by "\n"), joined by blank lines: what a reply's copy copies. */
function replyText(threadId: string, ids: string): string {
  const want = new Set(ids.split("\n"));
  return getThreadItems(threadId)
    .flatMap((x: ThreadItemView) => (want.has(x.id) && x.kind === "text" && !x.apiError ? [x.text] : []))
    .join("\n\n");
}

/**
 * Copies Ember's reply (lib/ember: its text row's `answer`): a 24px button at the reply's
 * top right, shown while the reply is hovered, and while it shows its check after a copy
 * (thread.css: [data-copied]). A thread's turn copies from its gutter (GutterRow).
 */
function CopyAnswer({ answer }: { answer: string }) {
  const { threadId } = useThreadCtx();
  const { copied, copy } = useCopied();
  const onClick = () => {
    void copy(replyText(threadId, answer));
  };
  const label = copied ? "Copied" : "Copy reply";
  return (
    <Tip label={label}>
      <button type="button" className="tb copy-answer" aria-label={label} data-copied={copied || undefined} data-testid="thread-copy-answer" onClick={onClick}>
        <CopyIcon copied={copied} />
      </button>
    </Tip>
  );
}

/** Claude's text: markdown, with a caret while it streams; the turn's final answer gets more air. */
const TextRow = memo(function TextRow({ id, final, answer }: { id: string; final: boolean; answer?: string }) {
  const { threadId } = useThreadCtx();
  const it = useThreadItem(threadId, id);
  // Claude's reply: its shell blocks offer Run in terminal (CodeActions). A finished reply's
  // blocks are all complete, so the context needs no text and stays put across renders;
  // while it streams StreamingMarkdown gives the growing last block its own.
  const run = useMemo(() => ({ threadId, text: "", streaming: false }), [threadId]);
  const markdown = useContext(TextMarkdownContext);
  if (it?.kind !== "text") return null;
  const md = it.streaming ? (
    <StreamingMarkdown text={it.text} threadId={threadId} />
  ) : (
    <CodeRunContext.Provider value={run}>{markdown ? markdown(it.text) : <ThreadMarkdown>{it.text}</ThreadMarkdown>}</CodeRunContext.Provider>
  );
  // The thread's own answers can be cited (components/thread/cite); a subagent's text cannot.
  const citable = it.parentToolUseId === "";
  return (
    <div
      className={final ? "a-md final selectable" : "a-md selectable"}
      data-testid="thread-text"
      data-final={final || undefined}
      data-streaming={it.streaming || undefined}
      data-cite-item={citable ? it.id : undefined}
      data-find-item={citable && !it.apiError ? it.id : undefined}
    >
      {md}
      {answer && <CopyAnswer answer={answer} />}
    </div>
  );
});

/** An AskUserQuestion: "Asked [Header] answer" once answered, amber "waiting for you" while it asks. */
const QuestionRow = memo(function QuestionRow({ id }: { id: string }) {
  const { threadId } = useThreadCtx();
  const it = useThreadItem(threadId, id);
  const [open, toggle] = useToggle(id, false);
  if (it?.kind !== "question") return null;
  const r = it.request;
  const questions = questionsOf(r.inputJson);
  const first = questions[0];
  if (r.state === "pending") {
    return (
      <Row
        icon={MessageCircleQuestionMark}
        label={
          <>
            Asking <b>{questions.length === 1 ? "a question" : `${String(questions.length)} questions`}</b>
          </>
        }
        meta={
          <span className="t-amber" data-testid="thread-waiting">
            waiting for you
          </span>
        }
        testId="thread-question-row"
        data={{ "data-waiting": "true" }}
      />
    );
  }
  const answered = r.state === "allowed";
  const answer = first ? (r.answers[first.question] ?? "") : "";
  return (
    <div>
      <Row
        icon={MessageCircleQuestionMark}
        label={
          answered ? (
            <>
              Asked {first?.header && <span className="q-hdr">{first.header}</span>} <b>{answer}</b>
              {questions.length > 1 && <span className="text-cf-text-muted"> +{questions.length - 1}</span>}
            </>
          ) : (
            <>Question {r.state === "denied" ? "skipped" : "withdrawn"}</>
          )
        }
        meta={answered ? "answered" : undefined}
        expanded={questions.length > 0 ? open : undefined}
        onToggle={toggle}
        testId="thread-question-row"
      />
      {open && (
        // The find bar searches this detail (an answer counts here, not in the summary that repeats it).
        <dl className="detail grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-body-sm selectable" data-find-item={it.parentToolUseId === "" ? it.id : undefined}>
          {questions.map((q) => (
            <div key={q.question} className="contents">
              <dt className="text-cf-text-muted">{q.question}</dt>
              <dd>{r.answers[q.question] ?? "—"}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
});

/** A permission request without a tool row (a call denied before it ran). */
const PermissionRow = memo(function PermissionRow({ id }: { id: string }) {
  const { threadId } = useThreadCtx();
  const it = useThreadItem(threadId, id);
  if (it?.kind !== "permission") return null;
  const r = it.request;
  const waiting = r.state === "pending";
  return (
    <Row
      icon={ShieldAlert}
      label={
        <>
          {waiting ? "Asks to use" : r.decision === "auto_denied" ? "Not allowed:" : "Permission for"} <b>{r.displayName || r.toolName}</b>
          {r.description && <span className="text-cf-text-muted"> {r.description}</span>}
        </>
      }
      meta={waiting ? <span className="t-amber">waiting for you</span> : <span className={r.state === "allowed" ? "chip ok" : "chip fail"}>{r.state === "allowed" ? approvalLabel(r.decision) : r.state}</span>}
      testId="thread-permission-row"
    />
  );
});

/** An error (the daemon's, or Claude Code's API-error text), a compaction, or a local command's output. */
const NoteRow = memo(function NoteRow({ id }: { id: string }) {
  const { threadId } = useThreadCtx();
  const it = useThreadItem(threadId, id);
  const [open, toggle] = useToggle(id, false);
  if (!it) return null;
  if (it.kind === "error" || (it.kind === "text" && it.apiError)) {
    return (
      <div className="my-1.5 flex items-start gap-2 rounded-md border border-cf-error/30 bg-cf-error/5 px-2.5 py-1.5 text-body-sm selectable" data-testid="thread-error">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0 t-red" aria-hidden />
        <span className="t-red whitespace-pre-wrap">{it.text}</span>
      </div>
    );
  }
  if (it.kind === "compaction") {
    const k = (n: number) => (n >= 1000 ? `${String(Math.round(n / 1000))}k` : String(n));
    return (
      <div>
        <Row
          icon={FoldVertical}
          label={`Compacted the conversation${it.trigger === "auto" ? " (automatically)" : ""}`}
          meta={it.preTokens > 0 ? `${k(it.preTokens)} → ${k(it.postTokens)} tokens` : undefined}
          expanded={it.summary ? open : undefined}
          onToggle={toggle}
          testId="thread-compaction"
        />
        {open && it.summary && (
          <div className="detail text-caption">
            <ThreadMarkdown>{it.summary}</ThreadMarkdown>
          </div>
        )}
      </div>
    );
  }
  if (it.kind === "commandOutput") {
    const text = it.text.replace(/<\/?local-command-std(out|err)>/g, "").trim();
    return <Row icon={SquareChevronRight} label={<span className="selectable">{text}</span>} testId="thread-command-output" />;
  }
  return null;
});

/**
 * A system note (the daemon's, not Claude's). A fork's "Forked from …" (and any note
 * without a style of its own) is one quiet centered line between hairlines, the sketch's
 * divider (docs/sketches/rendered-thread): it marks where the history the fork copied from
 * its parent ends. "Created by …" and a subagent's end are one-line notes of their own.
 */
const SystemNoteRow = memo(function SystemNoteRow({ id }: { id: string }) {
  const { threadId } = useThreadCtx();
  const it = useThreadItem(threadId, id);
  const run = useAgentRunOfNote(threadId, id);
  if (it?.kind !== "note") return null;
  const note = parseAgentNote(it.text, run?.description ?? "");
  if (note) return <AgentNoteRow note={note} atMs={it.createdAtMs} threadId={threadId} run={run && run.spawnDepth <= 1 ? run : undefined} />;
  if (it.createdBy !== "") return <CreatedByNoteRow createdBy={it.createdBy} text={it.text} atMs={it.createdAtMs} />;
  return (
    <div className="sysnote" role="separator" aria-label={it.text} data-testid="thread-note">
      <span className="selectable">{it.text}</span>
    </div>
  );
});

/**
 * The daemon's note at the top of a thread an agent created
 * (docs/notes/agents-3-lineage-gui.md, docs/notes/lineage-by-id.md): "↳ Created by
 * <creator> · brief: <brief>" on the lineage note's faint line, the age on the right. The
 * creator is the note's `createdBy` id (a fork's copied note carries it too): while it
 * exists, its current name is a link that opens it (as a sidebar click does); once
 * removed, the name the note recorded, muted.
 */
function CreatedByNoteRow({ createdBy, text, atMs }: { createdBy: string; text: string; atMs: number | null }) {
  const note = useMemo(() => parseCreatedByNote(text), [text]);
  const creator = useNoteCreator(createdBy, note.name);
  return (
    <LineageNote icon={<CornerDownRight aria-hidden />} atMs={atMs} testId="thread-created-by-note">
      <span className="lead">Created by</span>
      {creator.exists ? (
        <button
          type="button"
          className="nm"
          data-testid="thread-created-by-note-link"
          data-thread={creator.id}
          onClick={(e) => {
            e.stopPropagation();
            useUiStore.getState().select({ kind: "thread", id: creator.id }, { focusPrompt: true });
          }}
        >
          {creator.name}
        </button>
      ) : (
        <span className="nm gone" data-testid="thread-created-by-note-name">
          {creator.name}
        </span>
      )}
      {note.brief && (
        <>
          <span className="ghost" aria-hidden>
            ·
          </span>
          <Tip label={`brief: ${note.brief}`} whenTruncated>
            <span className="sum selectable" data-testid="thread-created-by-note-brief">
              brief: {note.brief}
            </span>
          </Tip>
        </>
      )}
    </LineageNote>
  );
}

/** "just now", "5m ago": the note's age on the shared 30 s clock. */
function NoteAge({ atMs }: { atMs: number }) {
  const now = useNow(30_000);
  return <>{formatAge(atMs, now, { minutes: true, hours: true, days: true })}</>;
}

/**
 * The daemon's note when a background subagent ends (docs/notes/agents-1-daemon.md):
 * one quiet line, a check (emerald) or a cross (red), "Agent finished · name", the report's
 * first line ellipsised, and its age on the right; when its run is known, "Open ›" after
 * the age (on hover) shows the run in the read-only subagent view.
 */
function AgentNoteRow({ note, atMs, threadId, run }: { note: ReturnType<typeof parseAgentNote> & object; atMs: number | null; threadId: string; run?: AgentRunView }) {
  const Icon = note.failed ? CircleX : CircleCheck;
  return (
    <div className="agentnote" role="note" data-testid="thread-agent-note" data-failed={note.failed || undefined}>
      <Icon className={note.failed ? "t-red" : "t-emerald"} aria-label={note.failed ? "Failed" : "Finished"} />
      <span className="nm">{note.failed ? "Agent failed" : "Agent finished"}</span>
      <span className="ghost" aria-hidden>
        ·
      </span>
      <span className="nm" data-testid="thread-agent-note-name">
        {note.name}
      </span>
      {note.summary && (
        <Tip label={note.summary} whenTruncated>
          <span className="sum" data-testid="thread-agent-note-summary">
            {note.summary}
          </span>
        </Tip>
      )}
      {atMs !== null && (
        <span className="ago">
          <NoteAge atMs={atMs} />
        </span>
      )}
      {run && <AgentOpen threadId={threadId} runId={run.id} name={note.name} testId="thread-agent-note-open" />}
    </div>
  );
}

/** A running step's elapsed time ("12s", "1m 4s"), on the shared 1 s clock. */
function StepElapsed({ from }: { from: number }) {
  const now = useNow(1000);
  return <span className="tabular-nums">{formatDuration(now - from, ELAPSED)}</span>;
}

/**
 * A collapsed strip's one row: the latest step's icon and label (while it runs, the icon in
 * the info tone and the label in the running tense, shimmering), then its elapsed time while
 * running and the run's step count ("12s · 3 steps"; a finished latest step's own meta is
 * left out: "12 steps").
 */
function StripLatest({ step, steps, onToggle }: { step: StripStep; steps: number; onToggle: () => void }) {
  const { threadId, cwd } = useThreadCtx();
  // A group's latest member is the one that may still run.
  const it = useThreadItem(threadId, step.type === "tool" ? step.id : (step.ids[step.ids.length - 1] ?? ""));
  const t = it?.kind === "tool" ? it : null;
  const running = t?.status === "running";
  const from = running ? t.createdAtMs : null;
  const icon = step.type === "tool" ? toolIcon(step.name) : step.names[0] === "Read" ? FileText : Search;
  const label = step.type === "group" ? groupLabel(step.names) : t ? <ToolLabel t={t} tense={running ? "running" : "done"} cwd={cwd} /> : null;
  return (
    <Row
      icon={icon}
      {...runningLook(running)}
      label={running ? <RowShimmer ordinal={t.ordinal}>{label}</RowShimmer> : label}
      meta={
        <span data-testid="thread-strip-meta">
          {from !== null && (
            <>
              <StepElapsed from={from} />
              {" · "}
            </>
          )}
          {stepsLabel(steps)}
        </span>
      }
      expanded={false}
      onToggle={onToggle}
      testId="thread-strip-row"
      data={{ "data-running": running ? "true" : undefined }}
    />
  );
}

/**
 * A run of work in the live turn as one row (docs/notes/live-tool-strip.md): collapsed,
 * the latest step and the step count; a click expands it in place to an "N steps" head
 * (a list icon, chevron down) over the run's own rows, indented like a group's members.
 * Expanded or not is the reader's choice per run (keyed by its first item), so it holds
 * as the run grows, for the rest of the turn.
 */
const StripRow = memo(function StripRow({ node }: { node: Extract<WorkNode, { type: "strip" }> }) {
  const [open, toggle] = useToggle(node.expandKey, false);
  return (
    <div className="strip" data-testid="thread-strip" data-open={open || undefined}>
      {open ? (
        <>
          <Row icon={List} label={stepsLabel(node.steps)} expanded onToggle={toggle} testId="thread-strip-head" />
          <div className="members">
            {node.nodes.map((n) => (
              <WorkNodeView key={n.key} node={n} />
            ))}
          </div>
        </>
      ) : (
        <StripLatest step={node.latest} steps={node.steps} onToggle={toggle} />
      )}
    </div>
  );
});

/** A row of a turn's work log. */
export function WorkNodeView({ node }: { node: WorkNode }) {
  switch (node.type) {
    case "tool":
      return <ToolRow node={node} />;
    case "group":
      return <GroupRow node={node} />;
    case "thinking":
      return <ThinkingRow node={node} />;
    case "text":
      return <TextRow id={node.id} final={node.final} answer={node.answer} />;
    case "question":
      return <QuestionRow id={node.id} />;
    case "permission":
      return <PermissionRow id={node.id} />;
    case "note":
      return <NoteRow id={node.id} />;
    case "system":
      return <SystemNoteRow id={node.id} />;
    case "steer":
      return <UserRow id={node.id} steer since={node.since} />;
    case "strip":
      return <StripRow node={node} />;
    case "html":
      return <HtmlRow node={node} />;
    case "theme":
      return <ThemeCardRow id={node.id} />;
  }
}

const WAKE_ICONS: Readonly<Record<WakeTone, { icon: LucideIcon; cls: string; label: string }>> = {
  ok: { icon: CircleCheck, cls: "t-emerald", label: "Finished" },
  attention: { icon: CircleAlert, cls: "t-amber", label: "Needs attention" },
  fail: { icon: CircleX, cls: "t-red", label: "Failed" },
};

/**
 * A message the daemon sent for a wake subscription (docs/notes/agents-4-wake.md): one
 * note per wake, several when the daemon sent a batch of thread wakes as one message
 * (docs/notes/orch-wakes-content.md).
 */
function WakeNotes({ wake, atMs, delivery }: { wake: WakeView; atMs: number | null; delivery: DeliveryView | undefined }) {
  const lines = useMemo(() => wakeLines(wake), [wake]);
  const waiting = delivery === "queued" || delivery === "unsent" ? delivery : null;
  return (
    <>
      {lines.map((line, i) => (
        <WakeNoteRow key={i} line={line} atMs={atMs} waiting={i === 0 ? waiting : null} />
      ))}
    </>
  );
}

/**
 * A wake drawn as a lineage note instead of a bubble (docs/notes/agents-3-lineage-gui.md):
 * the tone's icon, "Woken by <thread>: idle, finished", the report's summary, the age, and
 * the payload as a JSON block once expanded. The thread's name is a link while it exists
 * (its current name; the payload's otherwise); an action run's name is plain text. `waiting`:
 * Claude has not read the wake yet, or never did (QueuedTag), on a batch's first line only.
 */
function WakeNoteRow({ line, atMs, waiting }: { line: WakeLine; atMs: number | null; waiting: "queued" | "unsent" | null }) {
  const { threadId } = useThreadCtx();
  const exists = useThreadsStore((s) => line.threadId !== "" && line.threadId in s.byId);
  const current = useThreadsStore((s) => (line.threadId ? (s.byId[line.threadId]?.name ?? "") : ""));
  const name = current || line.name;
  const look = WAKE_ICONS[line.tone];
  const Icon = look.icon;
  return (
    <LineageNote icon={<Icon className={look.cls} aria-label={look.label} />} atMs={atMs} body={{ label: "Wake payload", lang: "json", code: line.json }} testId="thread-wake-note">
      <span className="lead">Woken by</span>
      {name && (
        <span className="who">
          {exists ? (
            <button
              type="button"
              className="nm"
              data-testid="thread-wake-note-link"
              data-thread={line.threadId}
              onClick={(e) => {
                e.stopPropagation();
                // A child that woke its lead opens as a preview; the lead from its child, kept (stores/openThread.ts).
                openThread(line.threadId, { from: threadId });
              }}
            >
              {name}
            </button>
          ) : (
            <span className={line.threadId ? "nm gone" : "nm plain"} data-testid="thread-wake-note-name">
              {name}
            </span>
          )}
          {line.detail && <span data-testid="thread-wake-note-detail">: {line.detail}</span>}
        </span>
      )}
      {line.summary && (
        <>
          {name && (
            <span className="ghost" aria-hidden>
              ·
            </span>
          )}
          <Tip label={line.summary} whenTruncated>
            <span className="sum" data-testid="thread-wake-note-summary">
              {line.summary}
            </span>
          </Tip>
        </>
      )}
      {waiting && <QueuedTag unsent={waiting === "unsent"} />}
    </LineageNote>
  );
}

/**
 * The resume note a message carried (docs/notes/orch-child-context.md): what the daemon told Claude before the
 * message after something other than the user stopped its previous turn, one muted line above it.
 */
function ResumeNoteRow({ note }: { note: string }) {
  const text = note.replace(/^\[code-foundry\] /, "");
  return (
    <LineageNote icon={<Info aria-label="Code Foundry note" />} atMs={null} testId="thread-resume-note">
      <span className="lead">Told Claude</span>
      <Tip label={text} whenTruncated>
        <span className="sum" data-testid="thread-resume-note-text">
          {text}
        </span>
      </Tip>
    </LineageNote>
  );
}

/**
 * When a turn's work started (epoch ms): its opening message's time (`since`, the header's),
 * or the setup's end when that came later (the first turn's work starts then); null when
 * unknown or `on` is false (nothing subscribed).
 */
function useTurnStart(threadId: string, since: string, on: boolean): number | null {
  const sent = useThreadStore((s) => (on && since ? (s.logs[threadId]?.byId[since]?.createdAtMs ?? null) : null));
  const setupEnd = useThreadsStore((s) => (on ? (s.byId[threadId]?.setup?.endedAtMs ?? null) : null));
  return sent !== null && setupEnd !== null ? Math.max(sent, setupEnd) : sent;
}

/** A stretch's length for a header or a caption ("3m 10s", "0s" under 50ms); "" when unknown. */
function spanText(ms: number | null): string {
  return ms === null ? "" : tookText(Math.max(0, ms)) || "0s";
}

/**
 * A user message: a turn's opening bubble, or a steer's smaller one inside the turn; a wake
 * message is a note either way, and a message from another thread that is neither this
 * thread's lead nor its worker a From row (FromRow, docs/notes/other-thread-lines.md). A
 * steer Claude read says how far into the turn (`since`: the turn's start item, as the
 * header's) it read it: "steered · +3m 10s · 14:15" (docs/notes/steer-segments.md).
 */
const UserRow = memo(function UserRow({ id, steer, since = "" }: { id: string; steer?: boolean; since?: string | undefined }) {
  const { threadId } = useThreadCtx();
  const it = useThreadItem(threadId, id);
  const readAt = it?.kind === "user" && it.delivery === "read" ? it.readAtMs : undefined;
  const start = useTurnStart(threadId, since, steer === true && readAt !== undefined);
  if (it?.kind !== "user") return null;
  const readAfter = readAt !== undefined && start !== null ? spanText(readAt - start) : "";
  const msg = it.wake ? (
    <WakeNotes wake={it.wake} atMs={it.createdAtMs} delivery={it.delivery} />
  ) : it.from?.relation === "other" ? (
    <FromRow
      id={it.id}
      fromId={it.from.threadId}
      wanted={it.from.reply === "wanted"}
      text={it.text}
      composerText={it.composerText}
      attachments={it.attachments}
      createdAtMs={it.createdAtMs}
      steer={steer}
      queued={it.delivery === "queued"}
      unsent={it.delivery === "unsent"}
    />
  ) : (
    <UserBubble
      text={it.text}
      composerText={it.composerText}
      attachments={it.attachments}
      createdAtMs={it.createdAtMs}
      steer={steer}
      delivery={it.delivery}
      readAfter={readAfter ? `+${readAfter}` : ""}
      findItem={it.parentToolUseId === "" ? it.id : undefined}
      foldKey={it.id}
      messageId={it.parentToolUseId === "" && !it.from ? it.id : undefined}
    />
  );
  if (!it.resumeNote) return msg;
  return (
    <>
      <ResumeNoteRow note={it.resumeNote} />
      {msg}
    </>
  );
});

/** A header's line: its parts with a "·" between them; the first one red when `red`. */
function Parts({ parts, red }: { parts: readonly string[]; red?: boolean }) {
  return parts.map((p, i) => (
    <span key={i} className="contents">
      {i > 0 && <span className="sep">·</span>}
      <span className={red && i === 0 ? "t-red" : undefined}>{p}</span>
    </span>
  ));
}

/**
 * A turn's header line. Live: the working circle, then its parts, the first one shimmering, never
 * a button. Finished: its parts behind a chevron whose click folds or unfolds the work below
 * it, plain text with nothing to fold. One component for both, so React keeps the element
 * as the live line turns into the finished one. `what` names it to a screen reader ("turn",
 * "agent").
 */
export function TurnHead({
  live = false,
  parts,
  red = false,
  folded = false,
  foldable = false,
  what = "turn",
  status,
  onToggle,
}: {
  live?: boolean;
  parts: readonly string[];
  red?: boolean;
  folded?: boolean;
  foldable?: boolean;
  what?: string;
  status?: string;
  onToggle?: () => void;
}) {
  return (
    <div className="thead" data-testid="thread-turn-header" data-live={live || undefined} data-folded={folded || undefined} data-status={status}>
      {live ? (
        <span className="line text-caption" data-testid="thread-working">
          <span className="ico">
            <StatusCircle tone="working" aria-hidden />
          </span>
          {parts.map((p, i) => (
            <span key={i} className="contents">
              {i > 0 && <span className="sep">·</span>}
              {i === 0 ? <Shimmer>{p}</Shimmer> : <span className="tabular-nums">{p}</span>}
            </span>
          ))}
        </span>
      ) : foldable ? (
        <button type="button" className="fold text-caption" aria-expanded={!folded} aria-label={`${folded ? "Show" : "Hide"} this ${what}'s work`} onClick={onToggle}>
          <span className="ico">
            <ChevronRight aria-hidden />
          </span>
          <Parts parts={parts} red={red} />
        </button>
      ) : (
        <span className="line text-caption" data-testid="thread-turn-header-line">
          <Parts parts={parts} red={red} />
        </span>
      )}
    </div>
  );
}

function stepsLabel(steps: number): string {
  return `${String(steps)} ${steps === 1 ? "step" : "steps"}`;
}

/**
 * A turn's header, under its user message and above its work
 * (docs/notes/thread-fold-3-header.md, turn-gutter.md). Finished: "Worked for 4m 8s"
 * ("Interrupted after 40s", "Failed after 3s" in red) behind a chevron (right when folded,
 * down when open); a click folds or unfolds the turn's work below it, and the header keeps
 * its place on screen (KeepRowContext). Its steps, cost and model are in the turn's gutter.
 * A turn whose fold would hide nothing has a plain line. Live (the turn
 * runs): the working circle, "Working" shimmering, the steps so far and the time since the
 * turn's message, always open. One component for both under one row key, so the live line
 * turns into the finished one in place.
 *
 * A turn split at steers (`row.seg`, docs/notes/steer-segments.md) has one per stretch:
 * "Worked for 3m 10s" over the first, "Continued for 2m 41s" over each after a steer, from
 * the times Claude read them (the daemon's clock, as the messages' times); the last one runs
 * to the turn_end's arrival, and an interrupted or failed turn says so there. Live, only the last
 * stretch's is: its steps and the time since the steer above it.
 */
const HeaderRow = memo(function HeaderRow({ row }: { row: Extract<TimelineRow, { type: "header" }> }) {
  const { threadId } = useThreadCtx();
  const keep = useContext(KeepRowContext);
  const { live, seg } = row;
  const it = useThreadItem(threadId, row.id);
  const start = useTurnStart(threadId, row.since, live || seg !== undefined);
  // A finished turn's header is fixed: only the live one ticks.
  const now = useNowSelect(1000, (n) => (live ? n : 0));
  const from = seg?.from ?? start;
  if (live) {
    const parts = ["Working"];
    if (row.steps > 0) parts.push(stepsLabel(row.steps));
    if (from !== null) parts.push(formatDuration(now - from, ELAPSED));
    return <TurnHead live parts={parts} />;
  }
  const toggle = () => {
    keep(row.key);
    setTurnFolded(threadId, seg?.fold ?? row.turn, !row.folded);
  };
  const end = it?.kind === "turnEnd" ? it : undefined;
  if (seg && seg.to !== null) {
    // A stretch before a steer: it ended when Claude read the steer.
    const took = spanText(from === null ? null : seg.to - from);
    const what = seg.index === 0 ? "Worked" : "Continued";
    return <TurnHead parts={[took ? `${what} for ${took}` : what]} folded={row.folded} foldable={row.foldable} onToggle={toggle} />;
  }
  if (!end) return null;
  // The last stretch of a split turn: from the read to the turn's end, both on the daemon's clock
  // (Claude's duration_ms starts a little after the message's time, so it is the gutter's total only).
  const took = seg ? spanText(seg.from === null || end.createdAtMs === null ? null : end.createdAtMs - seg.from) : tookText(end.durationMs);
  // An API failure ends with is_error and subtype success (docs/notes/api-error-reply-flag.md): no "(success)".
  const failedAs = end.subtype && end.subtype !== "success" ? ` (${end.subtype.replace(/_/g, " ")})` : "";
  const what = end.interrupted ? "Interrupted" : end.isError ? `Failed${failedAs}` : seg ? "Continued" : "Worked";
  const parts = [took ? `${what}${end.interrupted || end.isError ? " after" : " for"} ${took}` : what];
  return <TurnHead parts={parts} red={end.isError} folded={row.folded} foldable={row.foldable} onToggle={toggle} />;
});

/**
 * A finished turn's gutter, under its last row (docs/notes/turn-gutter.md): Copy (the
 * turn's reply, as Ember's reply copies), Fork from here (ForkFromHere.tsx), then in the
 * caption style its steps, cost, model and the time it ended. The row is always laid out at a
 * fixed height; only its contents show and hide, so nothing moves. They show at rest on the
 * thread's latest turn, on an older one while the pointer is over the turn or one of its
 * controls has the keyboard (turnActivity.ts), while Copy shows its check, and while a fork
 * from it runs.
 */
const GutterRow = memo(function GutterRow({ row }: { row: Extract<TimelineRow, { type: "gutter" }> }) {
  const { threadId } = useThreadCtx();
  const keep = useContext(KeepRowContext);
  const it = useThreadItem(threadId, row.id);
  const active = useTurnActive(row.turn);
  const models = useModelChoices();
  const { copied, copy } = useCopied();
  const fork = useForkFromTurn(threadId, row.id);
  const shown = row.latest || active || copied || fork.held;
  const end = it?.kind === "turnEnd" ? it : undefined;
  const info: string[] = [];
  // A turn split at steers: its headers say each stretch, the gutter the whole (docs/notes/steer-segments.md).
  const total = row.split && end ? tookText(end.durationMs) : "";
  if (total) info.push(`${total} total`);
  // A turn of a worker run has no header: its steps count is its fold toggle (lib/workerRuns).
  const toggle = row.fold === "folded" || row.fold === "open";
  if (row.steps > 0 && !toggle) info.push(stepsLabel(row.steps));
  // The daemon's measure of the turn and the model that replied. Without them (the daemon
  // could not tell the cost, the turn had no reply, an older daemon recorded it) the gutter
  // says nothing rather than guess: cost_usd is a running total whose base a restart
  // changes, and the thread's model may have changed since.
  const cost = end ? turnCostLabel(end.turnCostUsd) : "";
  if (cost) info.push(cost);
  if (end?.model) info.push(canonicalModelName(models, end.model));
  const at = sentTime(end?.createdAtMs ?? null);
  if (at) info.push(at);
  return (
    <div className="tgut text-caption" data-testid="thread-turn-gutter" data-shown={shown || undefined}>
      <div className="in">
        {row.reply && <GutterCopy label="Copy reply" copied={copied} copy={copy} text={() => replyText(threadId, row.reply)} testId="thread-copy-reply" />}
        <ForkFromHereButton threadId={threadId} held={fork.held} onFork={fork.fork} />
        {toggle && (
          <button
            type="button"
            className="steps"
            aria-expanded={row.fold === "open"}
            aria-label={`${row.fold === "open" ? "Hide" : "Show"} this turn's work`}
            data-testid="thread-gutter-steps"
            onClick={() => {
              keep(row.key);
              setTurnFolded(threadId, row.turn, row.fold === "open");
            }}
          >
            <ChevronRight aria-hidden />
            {row.steps > 0 ? stepsLabel(row.steps) : "Work"}
          </button>
        )}
        {info.length > 0 && (
          <span className="info">
            <Parts parts={info} />
          </span>
        )}
      </div>
    </div>
  );
});

/** One timeline row. */
export function TimelineRowView({ row }: { row: TimelineRow }) {
  switch (row.type) {
    case "user":
      return <UserRow id={row.id} />;
    case "header":
      return <HeaderRow row={row} />;
    case "gutter":
      return <GutterRow row={row} />;
    case "setup":
      return <SetupRow row={row} />;
    case "workers":
      return <WorkerCardRow row={row} />;
    case "peer":
      return <PeerLineRow row={row} />;
    default:
      return <WorkNodeView node={row} />;
  }
}

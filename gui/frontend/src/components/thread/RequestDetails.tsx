import type { ElementType, ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import type { AppTerminalView, ThreadRequestView } from "@/api/thread";
import { Tip } from "@/components/ui/tooltip";
import { shellTokens } from "@/lib/highlight";
import { askTarget } from "@/lib/needsAsk";
import { askerName, passedUpPermissionLine } from "@/lib/passUp";
import { askingAgentLabel, modeHint, permissionTitle } from "@/lib/threadRequest";
import { parseObject, relPath, str } from "@/lib/toolSummary";
import { useAgentInputOf } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { TokenSpans } from "./Code";
import { PromptDiff } from "./PromptDiff";

export function AskingAgent({ threadId, toolUseId }: { threadId: string; toolUseId: string }) {
  const label = askingAgentLabel(useAgentInputOf(threadId, toolUseId));
  return (
    <Tip label={label} whenTruncated>
      <span className="chip muted agent" data-testid="thread-asking-agent">{label}</span>
    </Tip>
  );
}

/** The hover card's start of a long box: its first three lines, at most 240 characters. */
function clip(text: string, preview: boolean): { shown: string; more: string } {
  const lines = text.split("\n");
  const first = lines.slice(0, 3).join("\n");
  const rest = lines.length - 3;
  if (!preview) return { shown: text, more: "" };
  if (first.length > 240) return { shown: first.slice(0, 240), more: "continues" };
  return { shown: first, more: rest > 0 ? `${String(rest)} more ${rest === 1 ? "line" : "lines"}` : "" };
}

function More({ text }: { text: string }) {
  return text ? <span className="mt-1 block text-caption text-cf-text-muted">… {text}</span> : null;
}

/** Truncate only in the hover card. Always tokenize the exact text being displayed. */
function Command({ text, preview }: { text: string; preview: boolean }) {
  const { shown, more } = clip(text, preview);
  return (
    <>
      <span className="text-cf-text-muted select-none">$ </span>
      <TokenSpans tokens={shellTokens(shown)} />
      <More text={more === "continues" ? "Command continues" : more} />
    </>
  );
}

/** Text that is not a command, as it is: no prompt sign, no shell colours. Bounded as a command is. */
function Text({ text, preview }: { text: string; preview: boolean }) {
  const { shown, more } = clip(text, preview);
  return (
    <>
      {shown}
      <More text={more === "continues" ? "Text continues" : more} />
    </>
  );
}

/** The user's terminal that a thread asks to read: what runs in it and where, its command, and its last lines (sketch r2). The hover card leaves the lines out. */
function Terminal({ t, preview }: { t: AppTerminalView; preview: boolean }) {
  return (
    <div className="cmdbox selectable" data-kind="terminal" data-testid={preview ? "needs-card-target" : "thread-request-terminal"}>
      <span className="block text-cf-text-muted">{t.folder ? `${t.name} · ${t.folder}` : t.name}</span>
      {t.command && (
        <span className="block">
          <span className="text-cf-text-muted select-none">$ </span>
          <TokenSpans tokens={shellTokens(t.command)} />
        </span>
      )}
      {!preview && t.tail.map((line, i) => <span key={i} className="block">{line}</span>)}
    </div>
  );
}

/**
 * A forwarded request uses its worker's project, permission mode and reason.
 *
 * The hover card (`preview`) heads it with a glyph and the tool. A card that asks (the thread's,
 * the popup's) is titled by its question alone: the tool is in the title where it is not Bash,
 * and a request of the app's would name the app as the asker. `Title` is the title's element (the
 * popup's is its dialog's title), `sub` the line under it. A second step (`step`) has its own
 * title and shows only what it is about: the command, the terminal or the change.
 */
export function RequestDetails({ r, threadId, cwd, preview = false, more, Title = "span", sub, step }: {
  r: ThreadRequestView;
  threadId: string;
  cwd: string;
  preview?: boolean;
  more?: ReactNode;
  Title?: ElementType;
  sub?: ReactNode;
  step?: { title: string };
}) {
  const passed = r.passedUp;
  const source = passed?.threadId || threadId;
  const name = useThreadsStore((s) => s.byId[source]?.name);
  const base = useThreadsStore((s) => s.byId[source]?.worktreePath || cwd);
  const mode = useThreadsStore((s) => s.byId[source]?.permissionMode ?? "");
  const input = parseObject(r.inputJson);
  const target = askTarget(r, base);
  const lines = target?.kind === "command" || target?.kind === "text" ? target.text.split("\n").length : 0;
  const raw = str(input, "description") || r.description;
  const description = target?.kind === "path" && (target.text === raw || target.text.endsWith(`/${raw}`)) ? "" : raw;
  // A request of the app's own: no permission mode asked, the sandbox did; the card says what the thread says it is for and what a yes does.
  const app = r.app;
  const hint = app ? "" : modeHint(mode, r.toolName);
  const reason = app ? "" : r.decisionReason || (r.blockedPath ? `Blocked path: ${relPath(r.blockedPath, base)}` : "");
  const why = reason.toLowerCase() === hint.toLowerCase() ? "" : reason;
  return (
    <>
      <div className="pend-h">
        {preview && <ShieldAlert aria-hidden />}
        <Title className="min-w-0 flex-1" data-testid={step ? "thread-session-title" : undefined}>{step?.title ?? permissionTitle(r, input, base)}</Title>
        {r.agentId && <AskingAgent threadId={source} toolUseId={r.toolUseId} />}
        {preview && (
          <span className="request-meta" data-testid="needs-card-tool">
            {r.displayName || r.toolName}{lines > 1 && ` · ${String(lines)} lines`}
          </span>
        )}
        {more}
      </div>
      {sub}
      {passed && !step && (
        <p className="pend-sub text-body-sm text-cf-text-muted" data-testid={preview ? "needs-card-passed-up" : "thread-permission-passed-up"}>
          {passedUpPermissionLine(askerName(source, name, passed.name), passed, !!app)}
        </p>
      )}
      {target && (
        <div className="cmdbox selectable" data-testid={preview ? "needs-card-target" : undefined} data-kind={target.kind}>
          {target.kind === "command" ? <Command text={target.text} preview={preview} /> : target.kind === "text" ? <Text text={target.text} preview={preview} /> : target.text}
        </div>
      )}
      {app?.terminal && <Terminal t={app.terminal} preview={preview} />}
      <PromptDiff r={r} cwd={base} />
      {!step && description && (!preview || app) && <p className="desc selectable" data-testid={app ? "thread-request-reason" : undefined}>{description}</p>}
      {!step && app?.note && <p className="desc" data-testid="thread-request-note">{app.note}</p>}
      {!step && (hint || why) && (
        <div className="desc">
          {hint && <span data-testid="thread-permission-hint">{mode === "auto" && why ? "Auto" : hint}</span>}
          {hint && why && " · "}
          {why && <span data-testid="thread-permission-why">{why}</span>}
        </div>
      )}
    </>
  );
}

import type { EmberBoard, EmberFollowUp, EmberFollowUpChange } from "@/gen/codefoundry/v1/ember_pb";
import { invokeCommand } from "@/api/command";
import { ms } from "@/api/timestamp";

export interface EmberFollowUpEventView {
  kind: string;
  atMs: number;
  text: string;
  itemId: string;
}

export interface EmberFollowUpView {
  id: string;
  requestId: string;
  title: string;
  project: string;
  instruction: string;
  atMs: number;
  state: "scheduled" | "running" | "needs" | "missed" | "delivered" | "canceled";
  revision: number;
  outcome: string;
  question: string;
  choices: readonly string[];
  createdAtMs: number;
  updatedAtMs: number;
  events: readonly EmberFollowUpEventView[];
}

export interface EmberFollowUpChangeView {
  action: "create" | "move" | "cancel";
  id: string;
  revision: number;
  requestId: string;
  title: string;
  project: string;
  instruction: string;
  atMs: number | null;
  previousAtMs: number | null;
}

export interface EmberFollowUpProposalView {
  id: string;
  itemId: string;
  createdAtMs: number;
  changes: readonly EmberFollowUpChangeView[];
}

function followUp(f: EmberFollowUp): EmberFollowUpView | null {
  const state = f.state;
  if (state !== "scheduled" && state !== "running" && state !== "needs" && state !== "missed" && state !== "delivered" && state !== "canceled") return null;
  return {
    id: f.id, requestId: f.requestId, title: f.title, project: f.project, instruction: f.instruction,
    atMs: ms(f.at) ?? 0, state, revision: f.revision, outcome: f.outcome, question: f.question, choices: f.choices,
    createdAtMs: ms(f.createdAt) ?? 0, updatedAtMs: ms(f.updatedAt) ?? 0,
    events: f.events.map((e) => ({ kind: e.kind, atMs: ms(e.at) ?? 0, text: e.text, itemId: e.itemId })),
  };
}

function change(c: EmberFollowUpChange): EmberFollowUpChangeView | null {
  const action = c.action;
  if (action !== "create" && action !== "move" && action !== "cancel") return null;
  return {
    action, id: c.id, revision: c.revision, requestId: c.requestId, title: c.title, project: c.project, instruction: c.instruction,
    atMs: ms(c.at), previousAtMs: ms(c.previousAt),
  };
}

export function toFollowUps(board: EmberBoard) {
  const followUps = board.followUps.map(followUp).filter((f) => f !== null);
  // Never offer approval of only the part of a batch this client understands.
  const followUpProposals = board.followUpProposals.flatMap((p) => {
    const changes = p.changes.map(change).filter((c) => c !== null);
    if (!changes.length || changes.length !== p.changes.length) return [];
    return [{ id: p.id, itemId: p.itemId, createdAtMs: ms(p.createdAt) ?? 0, changes }];
  });
  const unknown = followUps.length !== board.followUps.length || followUpProposals.length !== board.followUpProposals.length;
  return { followUps, followUpProposals, followUpError: board.followUpError || (unknown ? "Update Code Foundry to see all follow-ups." : "") };
}

async function command(name: string, args: Record<string, string>): Promise<void> {
  // These verbs address immutable proposal IDs or revision receipts directly.
  const response = await invokeCommand("ember.followup." + name, {
    activeView: "thread", activeThreadId: "", activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "",
  }, args);
  if (response.exitCode) throw new Error(response.message);
}

export function decideFollowUps(id: string, approve: boolean) {
  return command("answer", { id, decision: approve ? "allow" : "deny" });
}

export function actOnFollowUp(f: EmberFollowUpView, action: "move" | "run" | "cancel" | "answer", options: { atMs?: number; text?: string } = {}) {
  return command("act", {
    id: f.id, revision: String(f.revision), action,
    ...(options.atMs === undefined ? {} : { at: new Date(options.atMs).toISOString() }),
    ...(options.text === undefined ? {} : { text: options.text }),
  });
}

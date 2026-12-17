import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { randomUUID } from "node:crypto";
import { MessageOrigin } from "../src/gen/codefoundry/v1/thread_pb";
import { publicWord } from "./publicValue";
import type { EmberBoardInit } from "./ember";
import type { EmberChatScript } from "./emberChat";

type Change = { id: string; revision: number; action: string; requestId: string; title: string; instruction: string; project: string; at?: string; previousAt?: string };
type Proposal = { id: string; itemId: string; createdAt: string; changes: Change[] };
interface FollowUp extends Omit<Change, "action" | "previousAt"> {
  at: string; createdAt: string; updatedAt: string; state: string; outcome: string; question: string; choices: string[];
  events: { at: string; kind: string; text: string; itemId: string }[];
}
/** FollowUp.Public: the contract's words for its state and its events, for what leaves the app. */
export const publicFollowUp = <T extends { state?: string; events?: { kind?: string }[] }>(f: T): T =>
  ({ ...f, state: publicWord(f.state ?? ""), events: f.events?.map((e) => ({ ...e, kind: publicWord(e.kind ?? "") })) });
const ts = (s: string) => timestampFromDate(new Date(s));
const fail = (message: string): never => { throw new ConnectError(message, Code.FailedPrecondition); };
const now = () => new Date().toISOString();
const future = (at?: string) => at && Date.parse(at) > Date.now() ? new Date(at).toISOString() : fail("Choose a future time");
const fields = ({ id, revision, requestId, title, instruction, project }: Change | FollowUp) => ({ id, revision, requestId, title, instruction, project });

function create(c: Change, itemId: string, time: string): FollowUp {
  const at = c.at ?? fail("Missing time");
  return { ...fields(c), at, state: "scheduled", createdAt: time, updatedAt: time, outcome: "", question: "", choices: [],
    events: [{ kind: "scheduled", at: time, text: "Scheduled for " + at, itemId }] };
}

function update(f: FollowUp, state: string, kind: string, text: string, itemId = "", at = now()) {
  f.revision++;
  f.state = state;
  f.updatedAt = at;
  f.events.push({ kind, at, text, itemId });
  f.question = kind === "asked" ? text : "";
  f.choices = [];
  f.outcome = kind === "delivered" ? text : "";
}

/** The mock never starts a real clock or provider. The results fixture drives
 * the same transitions that a grouped wake reports in the daemon. */
export class MockFollowUps {
  followUps: FollowUp[] = [];
  proposals: Proposal[] = [];

  board(): Pick<EmberBoardInit, "followUps" | "followUpProposals"> {
    return {
      followUps: this.followUps.map((f) => ({
        ...f, at: ts(f.at), createdAt: ts(f.createdAt), updatedAt: ts(f.updatedAt), events: f.events.map((e) => ({ ...e, at: ts(e.at) })),
      })),
      followUpProposals: this.proposals.map((p) => ({
        ...p, createdAt: ts(p.createdAt), changes: p.changes.map(({ at, previousAt, ...c }) => ({
          ...c, ...(at && { at: ts(at) }), ...(previousAt && { previousAt: ts(previousAt) }),
        })),
      })),
    };
  }

  list(args: Record<string, string>) {
    const zone = args.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const local = (at: string) => clock.format(new Date(at)).replace(" ", "T");
    const today = local(now()).slice(0, 10);
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    const day = args.day === "today" ? today : args.day === "tomorrow" ? tomorrow : args.day;
    const dest = args["move-to"];
    const exclude = args.exclude?.toLowerCase().split("\n") ?? [];
    const followUps = this.followUps.filter((f) => {
      const title = f.title.toLowerCase();
      const date = local(f.at);
      const time = date.slice(11, 16);
      return (!args.state || publicWord(f.state) === args.state) && (!args.id || f.id === args.id) &&
        (!args.request || f.requestId === args.request) && (!dest || f.state === "scheduled") &&
        (!args.project || f.project.toLowerCase() === args.project.toLowerCase()) &&
        (!args.title || title.includes(args.title.toLowerCase())) && !exclude.some((x) => title.includes(x)) &&
        (!day || date.startsWith(day + "T")) && (!args.from || time >= args.from) && (!args.to || time < args.to);
    }).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    const changes = dest && followUps.map((f) => {
      const wall = dest + local(f.at).slice(10) + f.at.slice(19, 23);
      const ms = Date.parse(wall + "Z");
      // Check both offsets at a possible daylight-saving boundary.
      const matches = new Set<string>();
      for (const delta of [-86_400_000, 0, 86_400_000]) {
        const sample = new Date(ms + delta).toISOString();
        const offset = Date.parse(local(sample) + "Z") - Date.parse(sample.slice(0, 19) + "Z");
        const time = new Date(ms - offset).toISOString();
        if (local(time) === wall.slice(0, 19)) matches.add(time);
      }
      if (matches.size !== 1) return fail("Ambiguous or unavailable local time");
      return { action: "move", id: f.id, revision: f.revision, at: future([...matches][0]) };
    });
    return { now: now(), zone, followUps: followUps.map(publicFollowUp), proposals: this.proposals, ...(changes && { changes }) };
  }

  target(id: string, revision: number) {
    const f = this.followUps.find((f) => f.id === id);
    if (!f || f.revision !== revision) return fail("This follow-up has changed. Review the latest version.");
    return f;
  }

  propose(itemId: string, changes: Change[], requests: string[]) {
    if (!Array.isArray(changes) || !changes.length) return fail("No changes");
    const seen = new Set<string>();
    const proposal = { id: "fp-" + randomUUID(), itemId, createdAt: now(), changes: changes.map((c) => {
      if (c.action === "create") {
        if (!requests.includes(c.requestId) || !c.title || !c.instruction) return fail("A follow-up needs a request, title and instruction");
        return { ...fields(c), project: c.project || "", action: c.action, at: future(c.at), id: "fu-" + randomUUID(), revision: 1 };
      }
      const f = this.target(c.id, c.revision);
      if (seen.has(c.id) || !["move", "cancel"].includes(c.action) || !canChange(f, c.action)) return fail("Invalid schedule change");
      seen.add(c.id);
      return { ...fields(f), previousAt: f.at, action: c.action, ...(c.action === "move" && { at: future(c.at) }) };
    }) };
    this.proposals.push(proposal);
    return proposal;
  }

  decide(id: string, approve: string) {
    const p = this.proposals.find((p) => p.id === id);
    if (!p || !["true", "false"].includes(approve)) return fail("Review this schedule again");
    if (approve === "true") {
      // Check every receipt before mutating anything.
      for (const c of p.changes) {
        if (c.action !== "create" && !canChange(this.target(c.id, c.revision), c.action)) return fail("Invalid change");
        if (c.action !== "cancel") future(c.at);
      }
      for (const c of p.changes) {
        if (c.action === "create") this.followUps.push(create(c, p.itemId, now()));
        else changeTime(this.target(c.id, c.revision), c.action, c.at, p.itemId);
      }
    }
    this.proposals = this.proposals.filter((o) => o !== p);
  }

  act(a: Record<string, string>) {
    const f = this.target(a.id ?? "", Number(a.revision));
    const text = a.text?.trim() ?? "";
    const action = a.action ?? "";
    if (canChange(f, action)) changeTime(f, action, a.at);
    else if (action === "run" && f.state === "missed") update(f, "running", "run", "Run now requested");
    else if (action === "answer" && f.state === "needs" && text) update(f, "running", "answered", text);
    else if (action === "deliver" && f.state === "running" && text) update(f, "delivered", "delivered", text);
    else if (action === "ask" && f.state === "running" && text) {
      const choices = JSON.parse(a.choices ?? "[]") as string[];
      update(f, "needs", "asked", text);
      f.choices = choices;
    } else fail("Follow-up action no longer available");
    return f;
  }

  seed(s: EmberChatScript, mode: string) {
    const base = Date.now();
    const date = (day: number, hour: number) => {
      const d = new Date(base);
      d.setDate(d.getDate() + day);
      d.setHours(hour, 0, 0, 0);
      return d.toISOString();
    };
    const reply = (text: string, at: number) => {
      s.it({ case: "assistantText", value: { text } }, { at: new Date(at + 1000) });
      s.it({ case: "turnEnd", value: { subtype: "success", numTurns: 1, durationMs: 1200n } }, { at: new Date(at + 1200) });
    };
    const checks = [
      ["Code Foundry", "Release checks", "Check the release build and signing status. Flag anything that blocks shipping.", 1, 9],
      ["Atlas", "Review crash reports", "Compare the new crash rate with last week’s baseline.", 1, 13],
      ["Studio", "Check the landing page", "Check the mobile layout once the new fonts deploy.", 1, 15],
      ["Code Foundry", "Review open PRs", "Bring me the changes that still need review.", 2, 10],
      ["Relay", "Check queue latency", "Check the p95 after the worker rollout.", 3, 11],
      ["Atlas", "Summarize beta feedback", "Group the week’s feedback by issue. Leave the tickets alone.", 5, 16],
    ] as const;
    const results = mode === "results" || mode === "history";
    const run = base - (mode === "history" ? 26 * 3600_000 : 600_000);
    this.followUps = checks.map(([project, title, instruction, day, hour], i) => {
      const requestId = "follow-up-request-" + String(i);
      const time = run - (8 - i) * 3600_000;
      const at = results && i < 3 ? new Date(run).toISOString() : date(day, hour);
      s.it({ case: "userMessage", value: { text: project + " · " + new Date(at).toLocaleString("en-US", { weekday: "long", hour: "numeric" }) + " — " + instruction } }, { id: requestId, at: new Date(time) });
      reply("I’ll check in then.", time);
      return create({ id: "fu-" + String(i), action: "create", revision: 1, requestId, project, title, instruction, at }, requestId, new Date(time + 2000).toISOString());
    });
    if (mode === "proposal") {
      const time = base - 60_000;
      s.it({ case: "userMessage", value: { text: "Move tomorrow’s afternoon checks back two days. Leave the release checks alone." } }, { id: "move-afternoon", at: new Date(time) });
      reply("That moves Atlas and Studio. Release checks stay at 9 AM. Does this look right?", time);
      this.propose("move-afternoon", this.followUps.slice(1, 3).map((f) => ({ ...fields(f), action: "move", at: date(3, new Date(f.at).getHours()) })), []);
    }
    if (results) {
      const [release, crashes, studio] = this.followUps;
      if (!release || !crashes || !studio) return;
      const group = [release, crashes];
      for (const f of group) update(f, "running", "running", "Scheduled check started", "", new Date(run).toISOString());
      s.it({ case: "userMessage", value: { origin: MessageOrigin.WAKE, wakeTitle: "Two follow-ups", wakeJson: JSON.stringify({ kind: "follow-up", followUps: group.map(publicFollowUp) }), text: "[code-foundry wake] Two follow-ups" } }, { at: new Date(run) });
      update(release, "delivered", "delivered", "Build and signing passed on both platforms.", "", new Date(run + 1000).toISOString());
      update(crashes, "needs", "asked", "Crash rate doubled on iOS 18. Should I investigate or keep watching?", "", new Date(run + 2000).toISOString());
      crashes.choices = ["Investigate", "Keep watching"];
      reply("The release is clear to ship. Atlas needs a decision before I go further.", run + 3000);
      update(studio, "missed", "missed", "Ember was offline. Nothing ran.", "", new Date(run + 6000).toISOString());
    }
  }
}

function canChange(f: FollowUp, action: string) {
  return (action === "move" || action === "cancel") && (f.state === "scheduled" || f.state === "missed" || (f.state === "needs" && action === "cancel"));
}
function changeTime(f: FollowUp, action: string, at?: string, itemId = "") {
  if (action === "cancel") update(f, "canceled", "canceled", "Canceled", itemId);
  else {
    f.at = future(at);
    update(f, "scheduled", "moved", "Moved to " + f.at, itemId);
  }
}

import assert from "node:assert/strict";
import test from "node:test";
import { example } from "./fixture.ts";
import {
  accepted,
  addQuestion,
  addRequest,
  addTask,
  advance,
  assigned,
  canDemote,
  canSettle,
  current,
  demote,
  finish,
  focusFor,
  initiateFocus,
  line,
  makeThread,
  manager,
  openDecisions,
  owned,
  pending,
  promote,
  propose,
  recipients,
  regular,
  request,
  resolve,
  returnThread,
  startFocus,
  state,
  stats,
  tasksOf,
  team,
  thread,
  transfer,
} from "./model.ts";

function sidebar(m) {
  const d = openDecisions(m, "workspace")[0];
  return { d, jobs: tasksOf(m, d.request), owner: manager(m, d), r: request(m, d.request) };
}
function accept(m, d) {
  const v = current(d);
  assert.ok(resolve(m, d, d.versions.length, v.text, v.reason));
}

test("promotion changes the role once, retains original rendering and can start with no work", () => {
  const m = example();
  const t = thread(m, "dictation");
  const original = structuredClone(t);
  promote(m, t, "Compare startup times.", false);
  assert.equal(t.role, "ember");
  assert.equal(t.branch, original.branch);
  assert.deepEqual(t.messages.slice(0, original.messages.length), original.messages);
  assert.equal(t.messages[0].role, "thread");
  assert.equal(t.messages.at(-1).role, "ember");
  assert.equal(owned(m, t.id).length, 0);
  demote(m, t);
  assert.equal(
    regular(m).find((a) => a.id === t.id),
    t,
  );
  promote(m, t, t.brief, true);
  promote(m, t, t.brief, true);
  assert.equal(owned(m, t.id).length, 1);
  assert.equal(stats(m, t.id).waiting, 1);
  assert.equal(stats(m, t.id).working, 1);
  demote(m, t);
  assert.equal(team(m, t.id).length, 2);
  assert.equal(stats(m, t.id).decisions, 1);
});

test("one answer unblocks two assignments and sends only the approved text once", () => {
  const m = example();
  const { d, jobs } = sidebar(m);
  const f = startFocus(m, d);
  line(f, "you", "A private question, not an instruction.");
  assert.equal(startFocus(m, d), f);
  const before = stats(m, "workspace");
  assert.equal(before.decisions, 1);
  assert.equal(before.waiting, 2);
  assert.equal(before.working, 1);
  const base = d.versions.length;
  assert.ok(resolve(m, d, base, "Show a count.", "One row.", f));
  assert.equal(resolve(m, d, base, "Wrong duplicate.", "", f), false);
  assert.equal(focusFor(m, d), undefined);
  assert.equal(accepted(d).source, f.id);
  assert.equal(stats(m, "workspace").working, 3);
  for (const t of jobs) {
    const lines = thread(m, t.worker).messages;
    assert.equal(lines.filter((l) => l.text.startsWith("Show a count.")).length, 1);
    assert.equal(
      lines.some((l) => l.text.includes("private question")),
      false,
    );
  }
  assert.equal(stats(m, "security").waiting, 1);
});

test("a transfer during focus retargets the handoff and rejects a stale proposal", () => {
  const m = example();
  const { d, r, jobs } = sidebar(m);
  const f = startFocus(m, d);
  const original = accepted(d);
  const ids = jobs.map((t) => t.worker);
  propose(m, d, "Use the condensed layout.", "Fewer stops.", "Sidebar layout");
  assert.equal(accepted(d), original);
  transfer(m, r, thread(m, "resident"));
  assert.equal(manager(m, d).id, "resident");
  assert.equal(focusFor(m, d), f);
  assert.equal(stats(m, "workspace").working, 1);
  assert.equal(stats(m, "workspace").decisions, 0);
  assert.equal(resolve(m, d, f.focus.base, "Stale answer.", "", f), false);
  assert.equal(pending(d), true);
  assert.ok(resolve(m, d, d.versions.length, current(d).text, current(d).reason, f));
  assert.deepEqual(
    tasksOf(m, r.id).map((t) => t.worker),
    ids,
  );
  assert.equal(stats(m, "resident").working, 3);
  assert.equal(accepted(d).author, "Sidebar layout");
  assert.equal(f.focus.handed, d.versions.length);
  assert.equal(accepted(d).source, f.id);
});

test("another blocker or a pause wins over an otherwise valid answer", () => {
  const m = example();
  const { d, r, jobs } = sidebar(m);
  const [a, b] = jobs;
  b.stage = "paused";
  const extra = addQuestion(m, r, [a], "Question", "Detail", ["Yes", "No"], "Yes", "Reason");
  accept(m, d);
  assert.equal(state(m, a), "waiting");
  assert.equal(state(m, b), "paused");
  accept(m, extra);
  assert.equal(state(m, a), "working");
  assert.equal(state(m, b), "paused");
});

test("an adopted thread can leave only after its blockers and review are resolved", () => {
  const m = example();
  const { owner } = sidebar(m);
  const w = thread(m, "search");
  const branch = w.branch;
  const r = addRequest(m, owner, w.title, "Check the index.");
  const job = addTask(m, r, w.title, r.goal, w.project, w);
  assert.throws(() => addTask(m, r, w.title, r.goal, w.project, w));
  promote(m, w, "Another manager", true);
  assert.equal(w.role, "thread");
  const d = addQuestion(m, r, [job], "Question", "Detail", ["Yes", "No"], "Yes", "Reason");
  assert.equal(canDemote(m, owner), false);
  demote(m, owner);
  returnThread(m, job);
  assert.equal(assigned(m, w.id), job);
  accept(m, d);
  advance(m, owner.id);
  assert.equal(canDemote(m, owner), false);
  finish(m, job);
  const outcome = r.outcome;
  assert.ok(canDemote(m, owner));
  demote(m, owner);
  assert.equal(assigned(m, w.id), undefined);
  assert.equal(r.outcome, outcome);
  assert.equal(w.branch, branch);
  assert.equal(regular(m).includes(w), true);
  assert.equal(team(m, owner.id).filter((t) => t.stage !== "returned").length, 3);
});

test("reviews are scoped and settlement waits for every request and decision", () => {
  const m = example();
  const { owner, d, jobs } = sidebar(m);
  advance(m, owner.id);
  assert.equal(stats(m, owner.id).reviews, 1);
  assert.equal(stats(m, "security").reviews, 0);
  finish(m, jobs[0]);
  assert.equal(state(m, jobs[0]), "waiting");
  accept(m, d);
  advance(m, owner.id);
  finish(m, jobs[0]);
  assert.equal(request(m, d.request).outcome, undefined);
  assert.equal(canSettle(m, owner), false);
  team(m, owner.id).forEach((t) => finish(m, t));
  assert.equal(canSettle(m, owner), true);
  propose(m, d, "Updated guidance.", "Future work only.", "You");
  assert.equal(canSettle(m, owner), false);
  assert.deepEqual(recipients(m, d), []);
  accept(m, d);
  assert.equal(canSettle(m, owner), true);
  assert.ok(team(m, owner.id).every((t) => t.stage === "done"));
  owner.settled = "Shipped.";
  transfer(m, owned(m, "security")[0], owner);
  assert.equal(owned(m, "security").length, 1);
  assert.equal(stats(m, owner.id).working, 0);
});

test("an incoming revision holds a result and requests a fresh review before completion", () => {
  const m = example();
  const { d, jobs, owner } = sidebar(m);
  accept(m, d);
  advance(m, owner.id);
  propose(m, d, "Change the rule.", "New information.", "You");
  finish(m, jobs[0]);
  assert.equal(state(m, jobs[0]), "waiting");
  assert.equal(stats(m, owner.id).reviews, 1);
  accept(m, d);
  assert.equal(state(m, jobs[0]), "working");
  assert.equal(canSettle(m, owner), false);
});

test("an independent focus has a durable outcome without a worker", () => {
  const m = example();
  const owner = makeThread(m, "Policies", "ember");
  const f = initiateFocus(m, owner, "Archive or delete?", "Keep existing links.", "", []);
  const d = openDecisions(m, owner.id)[0];
  assert.equal(d.id, f.focus.decision);
  assert.equal(canSettle(m, owner), false);
  assert.equal(resolve(m, d, 1, "", "", f), false);
  assert.ok(resolve(m, d, 1, "Archive.", "Keep links.", f));
  assert.equal(team(m, owner.id).length, 0);
  assert.equal(canSettle(m, owner), true);
  assert.match(request(m, d.request).outcome, /Archive/);
});

test("starting focus holds only the checked tasks in the selected request", () => {
  const m = example();
  const { owner, jobs } = sidebar(m);
  const sw = team(m, owner.id).find((t) => t.title === "Project switcher");
  assert.throws(() => initiateFocus(m, owner, "My question", "", sw.request, [jobs[0].id]));
  const f = initiateFocus(m, owner, "Keep shortcuts?", "", sw.request, [sw.id]);
  assert.equal(stats(m, owner.id).waiting, 3);
  const d = openDecisions(m, owner.id).find((d) => d.id === f.focus.decision);
  assert.ok(resolve(m, d, 1, "Keep shortcuts.", "Avoid breakage.", f));
  assert.equal(state(m, sw), "working");
  assert.equal(stats(m, owner.id).waiting, 2);
});

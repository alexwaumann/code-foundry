import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmberBoardView } from "@/ember/api/ember";
import { actOnFollowUp, decideFollowUps, type EmberFollowUpChangeView, type EmberFollowUpProposalView, type EmberFollowUpView } from "@/ember/api/emberFollowUps";
import { followUpResultKey } from "@/ember/lib/emberFollowUpJournal";
import { EmberAgenda, EmberFollowUpProposalCard } from "./EmberAgenda";
import { localMinute, parseLocalMinute, stamp, timeZone } from "./emberAgendaModel";

vi.mock("@/ember/api/emberFollowUps", () => ({ actOnFollowUp: vi.fn(), decideFollowUps: vi.fn() }));
const act = vi.mocked(actOnFollowUp);
const decide = vi.mocked(decideFollowUps);
const now = new Date(2026, 11, 13, 18, 12).getTime();
const monday = new Date(2026, 11, 14, 9).getTime();
const day = 86_400_000;
const request = { id: "r", title: "Mac", itemId: "original", createdAtMs: now - day, updatedAtMs: now, taskIds: [], followupIds: [], decisionIds: [] };
const controls = { onClose: vi.fn(), onPin: vi.fn(), onContinue: vi.fn(), onJump: vi.fn<(id: string) => Promise<boolean>>() };
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string | RegExp) => { fireEvent.click(button(name)); };
const rows = () => screen.getAllByTestId("ember-agenda-row").map((row) => row.dataset.followUpId);

function follow(id: string, patch: Partial<EmberFollowUpView> = {}): EmberFollowUpView {
  return {
    id, requestId: request.id, title: id, project: "Atlas", instruction: "Check both builds. Keep the draft private.",
    atMs: monday, createdAtMs: now, updatedAtMs: now, revision: 1, state: "scheduled", question: "", choices: [], outcome: "",
    events: [{ atMs: now, kind: "scheduled", text: "Scheduled for " + new Date(monday).toISOString(), itemId: "original" }],
    ...patch,
  };
}

function board(followUps: EmberFollowUpView[], proposal?: EmberFollowUpProposalView): EmberBoardView {
  return {
    status: { enabled: true, threadId: "resident", consolidating: false, epoch: 1, counts: { todo: 0, doing: 0, blocked: 0, done: 0, cancelled: 0 } },
    requests: [request], tasks: [], timers: [], followUps, followUpProposals: proposal ? [proposal] : [],
  };
}

function Panel({ entries, start = "", at = now, pinned = false, canPin = true }: {
  entries: EmberFollowUpView[]; start?: string; at?: number; pinned?: boolean; canPin?: boolean;
}) {
  const [selection, onSelect] = useState(start);
  return <EmberAgenda board={board(entries)} now={at} selection={selection} onSelect={onSelect} pinned={pinned} canPin={canPin} {...controls} />;
}

beforeEach(() => {
  vi.setSystemTime(now);
  vi.clearAllMocks();
  controls.onJump.mockResolvedValue(true);
  act.mockResolvedValue(undefined);
  decide.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Ember agenda", () => {
  it("keeps decisions and missed runs above activity, pairs simultaneous slots and groups projects by the next date", () => {
    const entries = [
      follow("Third", { atMs: monday + day }), follow("Builds"), follow("Feedback", { project: "Orbit" }),
      follow("Active", { state: "running" }), follow("Offline", { state: "missed", atMs: now - day }),
      follow("Traffic", { state: "needs", question: "Use partial data?", updatedAtMs: now - 2 * day }),
    ];
    const { rerender } = render(<Panel entries={entries} />);
    expect(button("By date").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/3 upcoming · 2 projects/).textContent).toContain(timeZone(now, true));
    expect(rows()).toEqual(["Traffic", "Offline", "Active", "Builds", "Feedback", "Third"]);
    expect(screen.getAllByText("Simultaneous follow-ups")).toHaveLength(2);
    expect(screen.getByText("Tomorrow")).toBeTruthy();
    click("By project");
    expect(rows()).toEqual(["Traffic", "Offline", "Active", "Builds", "Third", "Feedback"]);
    expect(screen.getAllByTestId("ember-agenda-group")).toHaveLength(2);
    click(/Feedback/);
    click("Back to Follow-ups");
    expect(button("By project").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(button(/Feedback/));
    click("Pin beside chat");
    expect(controls.onPin).toHaveBeenCalledOnce();
    rerender(<Panel entries={entries} pinned />);
    click("Unpin from chat");
    expect(controls.onPin).toHaveBeenCalledTimes(2);
    rerender(<Panel entries={entries} canPin={false} />);
    expect(screen.queryByRole("button", { name: /Pin beside chat/ })).toBeNull();
    click("Close follow-ups");
    expect(controls.onClose).toHaveBeenCalledOnce();
  });

  it("moves deliveries to History at 24 hours and orders by outcome time, including cancellations", () => {
    const result = follow("Draft", { state: "delivered", outcome: "Ready to review.", updatedAtMs: now - day + 1,
      events: [...follow("Draft").events, { atMs: now - day, kind: "running", text: "Scheduled check started", itemId: "" },
        { atMs: now - day + 1, kind: "delivered", text: "Ready to review.", itemId: "" }] });
    const entries = [result, follow("Canceled build", { state: "canceled" }), follow("Older", { state: "delivered", updatedAtMs: now - 2 * day })];
    const { rerender } = render(<Panel entries={entries} />);
    expect(rows()).toEqual(["Draft"]);
    rerender(<Panel entries={entries} at={now + 1} />);
    expect(screen.queryAllByTestId("ember-agenda-row")).toHaveLength(0);
    click("History");
    expect(rows()).toEqual(["Canceled build", "Draft", "Older"]);
    click(/Draft/);
    expect(screen.getByText(result.outcome)).toBeTruthy();
    click("Show result");
    expect(controls.onJump).toHaveBeenCalledWith(followUpResultKey(result));
    click("Continue in chat");
    expect(controls.onContinue).toHaveBeenCalledWith(result);
    click("Back to History");
    expect(button("History").getAttribute("aria-pressed")).toBe("true");
  });

  it("counts the whole project and appends more rows in project order", () => {
    const entries = Array.from({ length: 60 }, (_, i) => follow(String(i), { atMs: monday + i * 60_000, project: i === 1 ? "Other" : "Atlas" }));
    render(<Panel entries={entries} />);
    click("By project");
    expect(screen.getByRole("heading", { name: "Atlas 59" })).toBeTruthy();
    const before = rows();
    click("More follow-ups");
    expect(rows().slice(0, before.length)).toEqual(before);
    expect(rows()).toHaveLength(entries.length);
    expect(rows().at(-1)).toBe("1");
  });

  it("shows scheduling events in local time and distinguishes the request from a later instruction", async () => {
    const event = { kind: "moved", text: "Moved from 2026-12-14T15:00:00Z to 2026-12-15T15:00:00Z", atMs: now, itemId: "later" };
    const f = follow("a", { events: [...follow("a").events, event] });
    render(<Panel entries={[f]} start={f.id} />);
    expect(screen.getByText(/Moved from/).textContent).toContain(stamp(Date.parse("2026-12-15T15:00:00Z"), now));
    click("View original");
    expect(controls.onJump).toHaveBeenCalledWith("original");
    controls.onJump.mockResolvedValueOnce(false);
    click("In chat");
    expect(controls.onJump).toHaveBeenCalledWith("later");
    expect((await screen.findByRole("status")).textContent).toMatch(/loaded conversation/);
  });

  it("links an earlier question to its own journal entry after the answer starts a new run", () => {
    const events = [
      ...follow("a").events,
      { atMs: monday, kind: "running", text: "Scheduled check started", itemId: "" },
      { atMs: monday + 1000, kind: "asked", text: "Group duplicates?", itemId: "" },
    ];
    const earlier = follow("a", { events, state: "needs", question: "Group duplicates?" });
    const latest = follow("a", { state: "running", events: [...events,
      { atMs: monday + 2000, kind: "answered", text: "Keep all the links.", itemId: "" }] });
    render(<Panel entries={[latest]} start={latest.id} />);
    click("In chat");
    expect(controls.onJump).toHaveBeenLastCalledWith(followUpResultKey(earlier));
    click("Show in chat");
    expect(controls.onJump).toHaveBeenLastCalledWith(followUpResultKey(latest));
  });
});

describe("follow-up actions", () => {
  const scheduled = follow("mac");
  const needs = follow("beta", { state: "needs", question: "Group duplicates?", choices: ["Combine all three", "Keep separate"] });

  it("sends the actual choice once per revision", () => {
    render(<Panel entries={[needs]} start={needs.id} />);
    click("Keep separate");
    click("Keep separate");
    expect(act).toHaveBeenCalledExactlyOnceWith(needs, "answer", { text: "Keep separate" });
  });

  it("preserves the freeform answer on error without applying it to a new question", async () => {
    act.mockRejectedValueOnce(new Error("Ember is offline"));
    const { rerender } = render(<Panel entries={[needs]} start={needs.id} />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
    expect(button("Send answer").disabled).toBe(true);
    fireEvent.change(input, { target: { value: " Only combine two. " } });
    click("Send answer");
    expect(act).toHaveBeenCalledWith(needs, "answer", { text: "Only combine two." });
    expect((await screen.findByRole("alert")).textContent).toContain("offline");
    expect(input.value).toContain("Only combine two.");
    rerender(<Panel entries={[{ ...needs, revision: 2, choices: [], question: "Which two?" }]} />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Keep separate")).toBeNull();
  });

  it("can retry a missed check and offers no edits while it is running", () => {
    const f = follow("missed", { state: "missed", outcome: "Ember was offline." });
    const { rerender } = render(<Panel entries={[f]} start={f.id} />);
    click("Run now");
    expect(act).toHaveBeenCalledExactlyOnceWith(f, "run");
    rerender(<Panel entries={[{ ...f, revision: 2, state: "running" }]} />);
    expect(screen.queryByText("Run now")).toBeNull();
    expect(screen.queryByText("Change time")).toBeNull();
    expect(screen.queryByText("Cancel follow-up")).toBeNull();
  });

  it("requires a valid future local time and a separate save after review", () => {
    render(<Panel entries={[scheduled]} start={scheduled.id} />);
    click("Change time");
    const input = screen.getByLabelText("New date and time");
    for (const value of ["", localMinute(now), localMinute(monday)]) {
      fireEvent.change(input, { target: { value } });
      expect(button("Review change").disabled).toBe(true);
    }
    const atMs = monday + 8 * day + 45 * 60_000;
    fireEvent.change(input, { target: { value: localMinute(atMs) } });
    click("Review change");
    expect(screen.getByText("To " + stamp(atMs, now))).toBeTruthy();
    expect(act).not.toHaveBeenCalled();
    click("Save new time");
    expect(act).toHaveBeenCalledExactlyOnceWith(scheduled, "move", { atMs });
  });

  it("does not save a time that elapsed during review", () => {
    render(<Panel entries={[scheduled]} start={scheduled.id} />);
    click("Change time");
    fireEvent.change(screen.getByLabelText("New date and time"), { target: { value: localMinute(now + 60_000) } });
    click("Review change");
    vi.setSystemTime(now + 60_000);
    click("Save new time");
    expect(screen.getByRole("alert").textContent).toMatch(/future/);
    expect(act).not.toHaveBeenCalled();
  });

  it("rejects dates that would silently roll over", () => {
    expect(parseLocalMinute("2027-02-29T09:00")).toBeNull();
    expect(parseLocalMinute("2027-03-01T24:00")).toBeNull();
    expect(parseLocalMinute("2028-02-29T13:30")).toBe(new Date(2028, 1, 29, 13, 30).getTime());
  });

  it("allows backing out of cancellation and requires fresh confirmation after a revision", () => {
    const { rerender } = render(<Panel entries={[scheduled]} start={scheduled.id} />);
    click("Cancel follow-up");
    click("Keep it");
    click("Cancel follow-up");
    const moved = { ...scheduled, revision: 2, atMs: monday + day };
    rerender(<Panel entries={[moved]} />);
    expect(screen.queryByText("Keep it")).toBeNull();
    click("Cancel follow-up");
    expect(act).not.toHaveBeenCalled();
    click("Cancel follow-up");
    expect(act).toHaveBeenCalledExactlyOnceWith(moved, "cancel");
  });
});

describe("schedule review", () => {
  const a = follow("Mac build");
  const b = follow("Check invoices", { project: "Ledger", instruction: "List mismatches. Leave all invoices untouched.", atMs: monday + day });
  const c = follow("Beta feedback", { project: "Orbit", instruction: "Keep duplicates separate.", atMs: monday + day * 2 });
  const create: EmberFollowUpChangeView = { ...c, previousAtMs: null, action: "create" };
  const move: EmberFollowUpChangeView = { ...a, action: "move", atMs: monday + 3_600_000, previousAtMs: monday };
  const cancel: EmberFollowUpChangeView = { ...b, action: "cancel", atMs: null, previousAtMs: b.atMs };
  const proposal = { id: "mixed", itemId: "later", createdAtMs: now, changes: [move, cancel, create] };

  it("previews every change, project, instruction and time before one decision for the whole agenda batch", () => {
    render(<EmberAgenda board={board([a, b], proposal)} now={now} selection="" onSelect={vi.fn()} pinned={false} canPin {...controls} />);
    const card = within(screen.getByTestId("ember-follow-up-proposal"));
    expect(card.getAllByRole("listitem")).toHaveLength(3);
    for (const item of [a, b, c]) {
      expect(card.getByText(item.title)).toBeTruthy();
      expect(card.getByText(item.project)).toBeTruthy();
      expect(card.getByText(item.instruction)).toBeTruthy();
    }
    expect(card.getByText("From " + stamp(monday, now))).toBeTruthy();
    expect(card.getByText("To " + stamp(monday + 3_600_000, now))).toBeTruthy();
    expect(card.getByText("Scheduled for " + stamp(b.atMs, now))).toBeTruthy();
    expect(card.getByText(stamp(c.atMs, now))).toBeTruthy();
    expect(card.getAllByRole("button")).toHaveLength(2);
    expect(decide).not.toHaveBeenCalled();
    click("Approve 3 changes");
    click("Decline");
    expect(decide).toHaveBeenCalledExactlyOnceWith(proposal.id, true);
    expect(act).not.toHaveBeenCalled();
  });

  it.each([
    [create, "Approve follow-up"], [move, "Approve move"], [cancel, "Approve cancellation"],
  ] as const)("supports a single $action in the journal", (change, label) => {
    const single = { ...proposal, id: change.action, changes: [change] };
    render(<EmberFollowUpProposalCard proposal={single} board={board([a, b], single)} />);
    click(label);
    expect(decide).toHaveBeenCalledExactlyOnceWith(change.action, true);
  });

  it("refuses an entire stale batch, still allows declining, and unlocks a replacement proposal", () => {
    const changed = { ...a, revision: 2 };
    const { rerender } = render(<EmberFollowUpProposalCard proposal={proposal} board={board([changed, b], proposal)} />);
    expect(button("Approve 3 changes").disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("changed");
    click("Decline");
    expect(decide).toHaveBeenCalledExactlyOnceWith("mixed", false);
    const fresh = { ...proposal, id: "new", changes: [cancel] };
    rerender(<EmberFollowUpProposalCard proposal={fresh} board={board([changed, b], fresh)} />);
    expect(button("Approve cancellation").disabled).toBe(false);
    rerender(<EmberFollowUpProposalCard proposal={fresh} board={board([changed, b])} />);
    expect(button("Approve cancellation").disabled).toBe(true);
    expect(button("Decline").disabled).toBe(true);
  });

  it("checks the current time again when approving a journal card", () => {
    const single = { ...proposal, changes: [{ ...create, atMs: now + 90_123 }] };
    render(<EmberFollowUpProposalCard proposal={single} board={board([], single)} />);
    expect(screen.getByText(/6:13:30.123 PM/)).toBeTruthy();
    vi.setSystemTime(now + 90_123);
    click("Approve follow-up");
    expect(decide).not.toHaveBeenCalled();
    expect(button("Approve follow-up").disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("passed");
  });

  it("shows the command error and lets the user retry or decline", async () => {
    decide.mockRejectedValueOnce(new Error("Could not save schedule"));
    render(<EmberFollowUpProposalCard proposal={proposal} board={board([a, b], proposal)} />);
    click("Approve 3 changes");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not save");
    expect(button("Approve 3 changes").disabled).toBe(false);
    click("Decline");
    expect(decide).toHaveBeenLastCalledWith(proposal.id, false);
  });
});

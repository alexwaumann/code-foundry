// @vitest-environment node
import { expect, it } from "vitest";
import { MockFollowUps } from "./emberFollowUps";

it("previews a local afternoon across offsets, excludes titles and rejects a stale batch", () => {
  const agenda = new MockFollowUps();
  const original = agenda.propose("ask", ["Notes", "Release checks", "Beta report"].map((title, i) => ({
    action: "create", title, project: "Atlas", requestId: "ask", instruction: "Check status",
    revision: 0, id: "", at: "2099-01-08T" + String(13 + i) + ":00:00-06:00",
  })), ["ask"]);
  expect(agenda.followUps).toHaveLength(0);
  agenda.decide(original.id, "true");
  const preview = agenda.list({ day: "2099-01-08", from: "12:00", to: "16:00", exclude: "RELEASE", project: "atlas",
    zone: "America/Chicago", "move-to": "2099-07-09" });
  expect(preview.followUps.map((f) => f.title)).toEqual(["Notes", "Beta report"]);
  expect(preview.changes).toMatchObject([{ at: "2099-07-09T18:00:00.000Z" }, { at: "2099-07-09T20:00:00.000Z" }]);
  const proposal = agenda.propose("move", preview.followUps.map((f) => ({ ...f, action: "move", at: "2099-07-09T15:00:00Z" })), []);
  const last = preview.followUps.at(-1);
  if (!last) throw new Error("Expected two matches");
  agenda.act({ id: last.id, revision: "1", action: "cancel" });
  expect(() => { agenda.decide(proposal.id, "true"); }).toThrow(/changed/);
  expect(agenda.followUps[0]?.revision).toBe(1);
  expect(agenda.proposals).toHaveLength(1);
});

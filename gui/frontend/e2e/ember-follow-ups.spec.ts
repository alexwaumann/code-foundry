import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";
import { openFromMore } from "./emberMore";

async function setup(page: Page, mode: "upcoming" | "proposal" | "results" | "history") {
  await resetMock();
  await mockPost("ember?enabled=true&followups=" + mode);
  await page.setViewportSize({ width: 1410, height: 940 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const pane = page.getByTestId("ember-pane");
  const clock = pane.getByTestId("ember-follow-up-clock");
  const agenda = pane.getByTestId("ember-agenda");
  const editor = pane.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await expect(clock).toBeVisible();
  const row = (id: number) => agenda.locator('[data-follow-up-id="fu-' + String(id) + '"]');
  return { pane, clock, agenda, editor, row };
}

test("six upcoming checks share one clock and preserve a draft across pin and Continue", async ({ page }) => {
  const { pane, clock, agenda, editor, row } = await setup(page, "upcoming");
  await expect(clock).toHaveAccessibleName(/6 upcoming/);
  await editor.fill("Next week’s plan");
  await clock.click();
  await expect(agenda.getByTestId("ember-agenda-row")).toHaveCount(6);
  await agenda.getByRole("button", { name: "By project" }).click();
  await expect(agenda.getByTestId("ember-agenda-group")).toHaveCount(4);
  await agenda.getByRole("button", { name: "Pin beside chat" }).click();
  await row(1).click();
  await agenda.getByRole("button", { name: "Continue in chat" }).click();
  await expect(editor).toHaveText("");
  await editor.fill("Check Android as well");
  await pane.getByRole("button", { name: "Back to main chat" }).click();
  await expect(editor).toHaveText("Next week’s plan");
  await agenda.getByRole("button", { name: "Continue in chat" }).click();
  await expect(editor).toHaveText("Check Android as well");
});

test("a direct move needs review and makes a conflicting proposal stale", async ({ page }) => {
  const { pane, clock, agenda, row } = await setup(page, "proposal");
  await clock.click();
  await row(1).click();
  await agenda.getByRole("button", { name: "Change time" }).click();
  const value = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10) + "T14:30";
  await agenda.getByLabel("New date and time").fill(value);
  await agenda.getByRole("button", { name: "Review change" }).click();
  await agenda.getByRole("button", { name: "Save new time" }).click();
  await expect(agenda.getByRole("button", { name: "Change time" })).toBeVisible();
  await agenda.getByRole("button", { name: "Close follow-ups" }).click();
  const proposal = pane.getByTestId("ember-follow-up-proposal");
  await expect(proposal.getByRole("button", { name: "Approve 2 changes" })).toBeDisabled();
  await proposal.getByRole("button", { name: "Decline" }).click();
  await expect(proposal).toHaveCount(0);
  await expect(clock).toHaveAccessibleName(/6 upcoming/);
});

test("a new check is reviewed in chat before it reaches the clock", async ({ page }) => {
  const { pane, clock } = await setup(page, "upcoming");
  const item = "follow-up-request-5";
  const at = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const changes = JSON.stringify([{ action: "create", requestId: item, project: "Atlas", title: "Collect more feedback", instruction: "Check again", at }]);
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.followup.propose", ${JSON.stringify({ item, changes })}, {quiet:true}))`);
  const proposal = pane.getByTestId("ember-follow-up-proposal");
  await expect(proposal).toContainText("Collect more feedback");
  await expect(clock).toHaveAccessibleName(/6 upcoming/);
  await proposal.getByRole("button", { name: "Approve follow-up" }).click();
  await expect(clock).toHaveAccessibleName(/7 upcoming/);
  await expect(proposal).toHaveCount(0);
});

test("a conversational edit shared with the journal is approved once, as a batch", async ({ page }) => {
  const { pane, clock, agenda, row } = await setup(page, "proposal");
  const proposal = pane.getByTestId("ember-follow-up-proposal");
  await expect(proposal).toBeVisible();
  await expect(proposal).not.toContainText("Release checks");
  await clock.click();
  await agenda.getByRole("button", { name: "Approve 2 changes" }).click();
  await expect(proposal).toHaveCount(0);
  await expect(clock).toHaveAccessibleName(/6 upcoming/);
  await expect(row(0)).toBeVisible();
  await expect(agenda.getByTestId("ember-agenda-group").first().getByTestId("ember-agenda-row")).toHaveCount(1);
  await row(1).click();
  await agenda.getByRole("button", { name: "Cancel follow-up" }).click();
  await agenda.getByRole("button", { name: "Cancel follow-up" }).click();
  await expect(clock).toHaveAccessibleName(/5 upcoming/);
});

test("a grouped delivery has individual links, a decision and a missed check", async ({ page }) => {
  const { pane, agenda, clock, row } = await setup(page, "results");
  const receipt = pane.getByTestId("ember-journal-follow-ups").filter({ hasText: "Build and signing passed" });
  await expect(receipt).toContainText("Crash rate doubled");
  await clock.click();
  await row(0).click();
  await agenda.getByRole("button", { name: "Show result" }).click();
  await expect(agenda).toBeHidden();
  await expect(receipt).toBeInViewport();
  await clock.click();
  await row(1).click();
  await agenda.getByRole("button", { name: "Investigate" }).click();
  await expect(agenda.getByTestId("ember-follow-up-detail")).toContainText("In progress");
  await agenda.getByRole("button", { name: "Back to Follow-ups" }).click();
  await row(2).click();
  await agenda.getByRole("button", { name: "Run now" }).click();
  await expect(agenda.getByTestId("ember-follow-up-detail")).toContainText("In progress");
});

test("only a successful delivery retires after 24 hours and stays in History", async ({ page }) => {
  const { pane, agenda, clock, row } = await setup(page, "history");
  // The two waiting on the user show on the clock and lead the agenda; the delivery has retired.
  await expect(clock).toHaveAccessibleName(/^2 follow-ups need you/);
  await clock.click();
  const needs = agenda.getByRole("region", { name: "Needs you" });
  await expect(needs).toContainText("Review crash reports");
  await expect(needs).toContainText("Check the landing page");
  await expect(needs).not.toContainText("Release checks");
  await page.keyboard.press("Escape");
  await expect(agenda).toBeHidden();
  await openFromMore(pane, "Requests");
  await page.getByRole("button", { name: /Follow-ups/ }).last().click();
  await agenda.getByRole("button", { name: "History" }).click();
  await row(0).click();
  await agenda.getByRole("button", { name: "View original" }).click();
  await expect(agenda).toBeHidden();
  await expect(pane.getByText(/Check the release build/).first()).toBeInViewport();
});

// The keyboard moving changes the window's context, and its commands are listed again. An Escape in
// the agenda before that list comes is the agenda's: it is not held for a command the list might bind.
test("Escape closes the agenda while the commands for the window's context are still on their way", async ({ page }) => {
  const { agenda, clock } = await setup(page, "history");
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  await page.route(/\.CommandService\/List$/, async (route) => {
    await held;
    await route.continue().catch(() => undefined);
  });
  await clock.click();
  await expect(agenda.getByRole("region", { name: "Needs you" })).toBeVisible();
  // The list the window has is for a context it has left, as on a busy Mac a moment after a click.
  await page.evaluate(async () => {
    const m = await (window as unknown as { __cfModule: (p: string) => Promise<{ useCommandsStore: { setState: (s: { contextKey: string }) => void } }> }).__cfModule("/src/stores/commands.ts");
    m.useCommandsStore.setState({ contextKey: "a context the window has left" });
  });
  await page.keyboard.press("Escape");
  await expect(agenda).toBeHidden();
  release();
});

const shots = process.env.SHOTS;
if (shots) {
  for (const scheme of ["dark", "light"] as const) {
    for (const mode of ["upcoming", "proposal", "results"] as const) {
      test("follow-ups " + mode + " " + scheme, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        const { pane, clock, agenda, row } = await setup(page, mode);
        const shot = async (name: string) => pane.screenshot({ path: shots + "/agenda-" + name + "-" + scheme + ".png", animations: "disabled", scale: "css" });
        await expect(pane.getByTestId("ember-journal-follow-ups").last()).toBeVisible();
        await shot(mode);
        await clock.click();
        await agenda.getByRole("button", { name: "Pin beside chat" }).click();
        await expect(agenda.getByRole("button", { name: "Unpin from chat" })).toBeVisible();
        await shot(mode + "-pinned");
        if (mode === "upcoming") {
          await agenda.getByRole("button", { name: "By project" }).click();
          await shot("projects");
        }
        if (mode === "results") {
          await row(1).click();
          await shot("decision");
          await page.setViewportSize({ width: 735, height: 820 });
          await expect(agenda.getByRole("button", { name: "Unpin from chat" })).toBeHidden();
          await shot("narrow");
        }
      });
    }
  }
}

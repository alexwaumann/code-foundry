import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

test("Ember links to the waiting worker and brings back one update when work finishes in another tab", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  const row = page.getByTestId("sidebar-ember");
  const pane = page.getByTestId("ember-pane");
  const recap = pane.getByTestId("ember-recap");
  await row.click();
  await expect(pane.getByTestId("thread-text").first()).toBeVisible();
  await mockPost("thread/status?id=s-ember-team-put&status=attention&reason=" + encodeURIComponent("question: 404 or 422?"));
  await pane.getByTestId("ember-ask").getByRole("button", { name: "Open thread Notes API: validate PUT /notes/:id" }).click();
  await expect(page.locator('[data-thread-id="s-ember-team-put"][data-region="content"]')).toBeVisible();

  const task = (verb: string, args: Record<string, string>) =>
    page.evaluate<{ resultJson: string }>(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.${verb}", ${JSON.stringify(args)}, {quiet:true}))`);
  const result = await task("add", { title: "Review release notes", state: "doing" });
  const { id } = JSON.parse(result.resultJson) as { id: string };
  await task("done", { id, outcome: "Ready for review" });
  await row.click();
  // Settings saves through the daemon, then the same visit can still jump to its task.
  await recap.getByRole("button", { name: "Adjust Ember’s updates" }).click();
  const choice = page.getByRole("combobox", { name: "Interruptions" });
  await choice.click();
  await page.getByRole("option", { name: /Decisions only/ }).click();
  await expect(choice).toHaveAttribute("data-value", "decisions");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(pane.getByTestId("ember-ask")).toBeVisible();
  await recap.getByRole("button", { name: /Since you left/ }).click();
  await recap.getByRole("button", { name: /Review release notes/ }).click();
  await expect(page.getByTestId("ember-board")).toBeVisible();
  await expect(recap).toHaveCount(0);
});

test("a delivered prompt opens the private editor and the saved source survives closing and reopening the drawer", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&empty=true");
  await openApp(page);
  const pane = page.getByTestId("ember-pane");
  const memory = page.getByRole("dialog", { name: "What Ember remembers" });
  const message = "Keep the release notes short for this project.";
  const fact = "Publish concise release notes.";
  await page.getByTestId("sidebar-ember").click();
  await pane.getByTestId("thread-composer").getByTestId("composer-input").click();
  await page.keyboard.type(message);
  await page.keyboard.press("Enter");
  const sent = pane.getByTestId("thread-user").filter({ hasText: message });
  await sent.locator(".bubble").hover();
  await sent.getByTestId("ember-remember-prompt").click();
  const editor = memory.getByLabel("What should Ember remember?");
  await expect(editor).toHaveValue(message);
  await editor.fill(fact);
  await memory.getByRole("button", { name: "Project", exact: true }).click();
  await memory.getByLabel("Project", { exact: true }).fill("Code Foundry");
  await memory.getByRole("button", { name: "Remember", exact: true }).click();
  await expect(memory.getByText(fact)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(memory).toHaveCount(0);
  await pane.getByTestId("ember-memory").click();
  const saved = memory.getByTestId("ember-memory-entry").filter({ hasText: fact });
  await saved.getByRole("button", { name: "Source" }).click();
  await expect(saved.locator("blockquote")).toContainText(message);
  await memory.getByRole("button", { name: "Close memory" }).click();
  await expect(pane.getByTestId("ember-memory")).toBeFocused();
});

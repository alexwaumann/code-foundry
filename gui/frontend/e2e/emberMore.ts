import type { Locator } from "@playwright/test";

/** Opens Ember's header ⋯ menu and picks Requests, Memory or Activity. */
export async function openFromMore(pane: Locator, name: "Requests" | "Memory" | "Activity"): Promise<void> {
  await pane.getByTestId("ember-more").click();
  await pane.page().getByRole("menuitem", { name }).click();
}

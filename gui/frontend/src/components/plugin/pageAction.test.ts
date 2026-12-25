import { expect, it } from "vitest";
import { opensTab } from "./pageAction";

// What can take the user away from the page goes on once the page is hidden, so that the page
// still hears how it went: a navigation, and an action that a click takes the user with.
it("goes on when it takes the user away from the page", () => {
  for (const name of ["thread.open", "terminal.new", "space.focus", "tab.move", "thread.next"]) expect(opensTab(name), name).toBe(true);
  for (const name of ["space.rename", "pane.resize", "thread.send", "thread.goto"]) expect(opensTab(name), name).toBe(false);
});

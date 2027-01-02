import { act, cleanup, render, screen } from "@testing-library/react";
import { useContext, useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyEntry, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { CARRY_MS, FamilyCarry } from "./FamilyCarry";
import { HeldContext } from "./heldContext";

// The page's side, that the next one takes the document as the last lets go of it in one commit, is
// PluginPageBody.test.tsx's ("a move to another view of the family").

const events: string[] = [];
/** A body: it says when it mounts and goes, and whether its page waits. */
function Body({ name }: { name: string }) {
  const held = useContext(HeldContext);
  useEffect(() => {
    events.push(`mount ${name}`);
    return () => { events.push(`unmount ${name}`); };
  }, [name]);
  return <p data-testid={`body ${name}`}>{held ? "held" : "shown"}</p>;
}
const shown = () => screen.queryAllByTestId(/^body /).map((el) => `${el.dataset.testid?.slice(5) ?? ""}:${el.textContent}`);
function live(watchKey: string, page = true) {
  act(() => {
    usePluginSurfacesStore.setState((s) => ({ watches: { ...s.watches, [watchKey]: { ...emptyEntry({ plugin: "projects", surface: "x" }), phase: "live", version: page ? 1 : 0, page: page ? ({} as never) : null } } }));
  });
}
const carry = (key: string, carries = "projects/projects") => <FamilyCarry watchKey={key} carries={carries}><Body name={key} /></FamilyCarry>;

beforeEach(() => {
  events.length = 0;
  usePluginSurfacesStore.setState({ watches: {}, pending: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps the body before on screen until the next one's watch has its page, then shows only the next", () => {
  live("index");
  const tab = render(carry("index"));
  tab.rerender(carry("project"));
  expect(shown()).toEqual(["index:shown", "project:held"]);
  live("project", false);
  expect(shown()).toEqual(["index:shown", "project:held"]);
  live("project");
  expect(shown()).toEqual(["project:shown"]);
  // Neither was mounted again: the next one went on where it was.
  expect(events).toEqual(["mount index", "mount project", "unmount index"]);
});

it("shows the next body at once when the watch has said already, or for another plugin or no family", () => {
  live("index");
  live("project");
  const tab = render(carry("index"));
  tab.rerender(carry("project"));
  expect(shown()).toEqual(["project:shown"]);
  tab.rerender(carry("workspace", "projects/other"));
  expect(shown()).toEqual(["workspace:shown"]);
  tab.rerender(carry("index", ""));
  tab.rerender(carry("project", ""));
  expect(shown()).toEqual(["project:shown"]);
});

it("shows the next body past the wait, as any new one, when its watch is slow", () => {
  vi.useFakeTimers();
  live("index");
  const tab = render(carry("index"));
  tab.rerender(carry("project"));
  act(() => { vi.advanceTimersByTime(CARRY_MS - 1); });
  expect(shown()).toEqual(["index:shown", "project:held"]);
  act(() => { vi.advanceTimersByTime(1); });
  expect(shown()).toEqual(["project:shown"]);
});

it("a second press while the first waits wins: the first one's late answer brings nothing back", () => {
  live("index");
  const tab = render(carry("index"));
  tab.rerender(carry("project"));
  tab.rerender(carry("workspace"));
  expect(shown()).toEqual(["index:shown", "workspace:held"]);
  live("project");
  expect(shown()).toEqual(["index:shown", "workspace:held"]);
  live("workspace");
  expect(shown()).toEqual(["workspace:shown"]);
  expect(events).toEqual(["mount index", "mount project", "unmount project", "mount workspace", "unmount index"]);
});

it("shows the next body once its watch failed, with what it says", () => {
  live("index");
  const tab = render(carry("index"));
  tab.rerender(carry("project"));
  act(() => {
    usePluginSurfacesStore.setState((s) => ({ watches: { ...s.watches, project: { ...emptyEntry({ plugin: "projects", surface: "x" }), error: "refused" } } }));
  });
  expect(shown()).toEqual(["project:shown"]);
});

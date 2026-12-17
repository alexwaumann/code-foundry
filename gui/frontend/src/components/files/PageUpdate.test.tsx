import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PageAccessView } from "@/api/page";
import { HOME_KEY } from "@/lib/compose";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getDraft, useComposeStore } from "@/stores/compose";
import { threadDraftKey } from "@/stores/threadActions";
import { useUiStore } from "@/stores/ui";
import { CF, seedWorld } from "@/test/projectsWorld";
import { PageUpdate } from "./PageUpdate";

/** What Ask Claude asks, and in which composer. When the notice is there at all: HtmlPreview.trust.test.tsx. */
const page: PageAccessView = { path: "/Users/me/src/app/docs/board.html", trusted: true, ownerThread: "", ownerSource: "", owners: [], unavailableReason: "" };

function ask(threadId: string | null, access = page) {
  render(<TooltipProvider><PageUpdate outdated access={access} threadId={threadId} /></TooltipProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Ask Claude" }));
}

beforeEach(() => {
  useComposeStore.setState({ drafts: {} });
  seedWorld();
  useUiStore.getState().select({ kind: "thread", id: "s-1" });
});
afterEach(cleanup);

describe("Ask Claude", () => {
  it("goes to the page's thread, after its draft, and names the file and what it should load", () => {
    useComposeStore.setState({ drafts: { [threadDraftKey("s-1")]: { ...getDraft("none"), text: "First this." } } });
    ask("s-1");
    expect(getDraft(threadDraftKey("s-1")).text).toMatch(/^First this\.\n\nPlease update the page ~\/src\/app\/docs\/board\.html .*load "\/cf\/v1\/bridge\.js" and no longer load "\/cf\/bridge\.js"/s);
  });

  it("names the first line of a self-contained page", () => {
    ask("s-1", { ...page, artifactSdk: true });
    expect(getDraft(threadDraftKey("s-1")).text).toContain('start with "<!-- cf:artifact v1 -->"');
  });

  it("opens a new thread's composer for a page without one: in the project that has the file", () => {
    ask(null, { ...page, path: `${CF}/docs/board.html` });
    const { selection } = useUiStore.getState();
    expect(selection).toMatchObject({ kind: "compose", projectId: expect.stringMatching(/./) as string });
    expect(getDraft(selection.kind === "compose" ? selection.projectId : "").text).toContain("board.html");
  });

  it("opens one without a project for a file that is in none", () => {
    ask(null);
    expect(getDraft(HOME_KEY).text).toContain("board.html");
  });
});

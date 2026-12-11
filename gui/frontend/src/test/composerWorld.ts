/**
 * The new-thread composer over the mock's world (src/test/projectsWorld.ts): the settings
 * the mock starts with (Sonnet 5.5 at medium, its model registry) and helpers for its
 * pickers. src/test/SelectedComposer.tsx renders the composer the selection shows.
 * Pair with src/test/daemonFakes.ts (thread.new and the other commands) and
 * src/test/composerFakes.ts (ListRefs, ListSkills, StageAttachment).
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, vi } from "vitest";
import { useComposeStore } from "@/stores/compose";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { resetComposerDaemon } from "./composerFakes";
import { resetDaemon } from "./daemonFakes";
import { MODELS } from "../../mock/models";
import { seedWorld } from "./projectsWorld";

/** What every send from the composer adds to thread.new's args: its setup runs in the background, with the draft to undo it (docs/notes/instant-threads-4-composer.md). */
export const BACKGROUND = { "background-setup": "true", "draft-json": expect.any(String) as string };

/** internal/model's registry as the mock's settings schema lists it. */
const MODEL_CHOICES = MODELS.map(({ value, label }) => ({ value, label }));

/** jsdom lays nothing out: ProseMirror, cmdk and Radix ask for rects, scrolling and observers. */
export function stubLayout(): void {
  const noRects = () => [] as unknown as DOMRectList;
  Range.prototype.getClientRects = noRects;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.getClientRects = noRects;
  Element.prototype.scrollIntoView = () => undefined;
  if (typeof Element.prototype.scrollTo !== "function") Element.prototype.scrollTo = () => undefined;
  if (typeof Element.prototype.hasPointerCapture !== "function") Element.prototype.hasPointerCapture = () => false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
  URL.createObjectURL = vi.fn(() => "blob:draft");
  URL.revokeObjectURL = vi.fn();
}

/**
 * The mock's world with its settings (`settings` over them: "threads.default_worktree":
 * "new" is e2e's freshCopyByDefault), no drafts, and the fakes reset.
 */
export function seedComposer(settings: Record<string, string> = {}): void {
  stubLayout();
  resetDaemon();
  resetComposerDaemon();
  seedWorld();
  useComposeStore.setState({ drafts: {}, refs: {}, preview: null });
  useSettingsStore.setState({
    modelChoices: MODEL_CHOICES,
    snapshot: { values: { "threads.default_model": "claude-sonnet-5-5[1m]", "threads.default_effort": "medium", ...settings }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] },
  });
}

/** Selects a project's new-thread composer (cmd+N, then its row). */
export function composeIn(projectId: string): void {
  act(() => {
    useUiStore.getState().select({ kind: "compose", projectId });
  });
}

/** Lets promises and effects settle (refs and skills arriving, a send's await chain). */
export async function settle(n = 5): Promise<void> {
  await act(async () => {
    for (let i = 0; i < n; i++) await Promise.resolve();
  });
}

/** Opens a composer picker by its trigger's test id ("composer-worktree") and returns its list. */
export async function openPicker(testId: string): Promise<HTMLElement> {
  act(() => {
    fireEvent.click(screen.getByTestId(testId));
  });
  return await screen.findByTestId(`${testId}-list`);
}

/**
 * In the model pill `testId` (ModelControls): opens it, picks the stop labelled `label` on
 * the track `track` ("model", "effort" or "permission"), and closes it with Enter.
 */
export async function pickStop(testId: string, track: "model" | "effort" | "permission", label: string): Promise<void> {
  act(() => {
    fireEvent.click(screen.getByTestId(testId));
  });
  const popover = await screen.findByTestId(`${testId}-popover`);
  act(() => {
    fireEvent.click(within(within(popover).getByTestId(`${testId}-${track}`)).getByRole("radio", { name: label }));
  });
  act(() => {
    fireEvent.keyDown(popover, { key: "Enter" });
  });
}

/** A picker list's option texts (Radix and cmdk render them as role option). */
export function optionTexts(list: HTMLElement): string[] {
  return within(list)
    .queryAllByRole("option")
    .map((o) => o.textContent);
}

/** Picks the option whose text contains `text` in an open picker list. */
export async function pickOption(list: HTMLElement, text: string): Promise<void> {
  const option = within(list)
    .getAllByRole("option")
    .find((o) => o.textContent.includes(text));
  if (!option) throw new Error(`no option "${text}" in ${optionTexts(list).join(" | ")}`);
  act(() => {
    fireEvent.click(option);
  });
  await settle();
}

/** The prompt as the draft stores it (composer-prompt's data-value). */
export function promptValue(): string {
  return screen.getByTestId("composer-prompt").getAttribute("data-value") ?? "";
}

/** Clicks the send button and lets the send's chain run. */
export async function send(): Promise<void> {
  act(() => {
    fireEvent.click(screen.getByTestId("composer-send"));
  });
  await settle(20);
}

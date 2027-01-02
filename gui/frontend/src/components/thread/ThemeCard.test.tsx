import { create } from "@bufbuild/protobuf";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UndoEventSchema } from "@/gen/codefoundry/v1/undo_pb";
import type { ThemeBase, UserThemeFile } from "@/themes";

// A thread's theme card over the app's themes, slots and undo list; its buttons go through the
// registry. The Undo rule itself: stores/themeCards.test.ts.
const runCommandForResult = vi.hoisted(() => vi.fn(() => Promise.resolve({ message: "", resultJson: "{}" })));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));

const { ThemeCard } = await import("./ThemeCard");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { setUserThemes, themeById } = await import("@/themes");
const { useThemesStore } = await import("@/stores/themes");
const { useSettingsStore } = await import("@/stores/settings");
const { useUndosStore, applyUndoEvent } = await import("@/stores/undos");
const { toUndoEventView } = await import("@/api/undo");
type UndoView = import("@/api/undo").UndoView;

function baseOf(id: string, edit: Partial<Omit<ThemeBase, "terminal">>): ThemeBase {
  const t = themeById.get(id);
  if (!t) throw new Error(`no curated theme ${id}`);
  return { ...t.base, ...edit, terminal: { ...t.base.terminal, ansi: [...t.base.terminal.ansi] } };
}

const OCEAN: UserThemeFile = {
  id: "ocean-dusk",
  name: "Ocean Dusk",
  scheme: "dark",
  source: "",
  from: "catppuccin-mocha",
  createdBy: "s-1",
  path: "",
  version: "v1",
  base: baseOf("catppuccin-mocha", { canvas: "#0b141c", surface: "#16232f", text: "#d7e3ea", accent: "#5fb3b3" }),
  overrides: { "--cf-sidebar-row-selected": "#1e2e3c" },
};
const LATTE: UserThemeFile = { id: "latte-softer", name: "Latte, softer", scheme: "light", source: "", from: "catppuccin-latte", createdBy: "s-3", path: "", base: baseOf("catppuccin-latte", { accent: "#8c6bb1" }) };
const NORD_COPY: UserThemeFile = { ...OCEAN, id: "nord-copy", name: "Nord, mine", from: "nord", base: baseOf("nord", {}), overrides: {} };

function slots(values: Record<string, string>): void {
  act(() => {
    useSettingsStore.setState((s) => ({ snapshot: { values: { ...s.snapshot?.values, ...values }, path: "", revision: (s.snapshot?.revision ?? 0) + 1, loadError: "", issues: [], restartPending: [] } }));
  });
}
/** A theme event: every theme, with a fresh history list for each (as the daemon's carries). */
function themes(files: UserThemeFile[], history: Record<string, string[]> = Object.fromEntries(files.map((f) => [f.id, []]))): void {
  act(() => {
    setUserThemes(files, false);
    useThemesStore.setState({ history });
  });
}

type Card = { file: UserThemeFile; applied: boolean; previous?: string; undoId?: string; undone?: boolean };
function show(...cards: Card[]) {
  return render(
    <TooltipProvider>
      {cards.map((c, i) => (
        <ThemeCard key={i} file={c.file} applied={c.applied} undo={{ scheme: c.file.scheme, id: c.file.id, previous: c.previous ?? "", undoId: c.undoId ?? "", undone: c.undone ?? false }} />
      ))}
    </TooltipProvider>,
  );
}
/** The window's undos, as the events stream's undo source sends them (api/undo_events.go). */
function undos(...list: UndoView[]): void {
  const e = create(UndoEventSchema, { undos: list.map((u) => ({ id: u.id, label: u.label, action: u.action, stands: u.stands ?? "", why: u.why ?? "" })) });
  act(() => {
    applyUndoEvent(toUndoEventView(e));
  });
}
const lasting = (id: string, stands: UndoView["stands"] = "as-left", why = ""): UndoView => ({ id, label: "Ocean Dusk applied to dark", action: "Undo", stands, ...(why && { why }) });
const cards = () => screen.getAllByTestId("thread-theme-card");
const undoOf = (card: HTMLElement) => within(card).queryByTestId<HTMLButtonElement>("thread-theme-undo");
const tipOf = async (card: HTMLElement) => {
  const tip = within(card).getByTestId("thread-theme-undo-tip");
  fireEvent.pointerMove(tip, { pointerType: "mouse" });
  fireEvent.focus(tip);
  await waitFor(() => {
    expect(document.querySelector('[data-slot="tooltip-content"]')).not.toBeNull();
  });
  return document.querySelector('[data-slot="tooltip-content"]')?.textContent;
};
const ran = () => (runCommandForResult.mock.calls as unknown as [string, Record<string, string>][]).map(([n, a]) => [n, a]);

beforeEach(() => {
  runCommandForResult.mockClear();
  useSettingsStore.setState({ snapshot: null });
  useUndosStore.setState({ list: [] });
  themes([OCEAN, LATTE]);
  slots({ "appearance.theme_dark": "ocean-dusk", "appearance.theme_light": "github-light" });
});
afterEach(() => {
  cleanup();
  setUserThemes([], false);
});

describe("ThemeCard", () => {
  it("shows the saved theme: name, scheme and origin, applied, nine swatches of the file's colours, pins and contrast", () => {
    show({ file: OCEAN, applied: true, previous: "catppuccin-mocha" });
    const [card] = cards();
    if (!card) throw new Error("no card");
    expect(within(card).getByTestId("thread-theme-name").textContent).toBe("Ocean Dusk");
    expect(card.textContent).toContain("dark · from Catppuccin Mocha");
    expect(within(card).getByTestId("thread-theme-applied").textContent).toBe("applied");
    const swatches = within(card).getByTestId("thread-theme-swatches").querySelectorAll("span");
    expect(swatches).toHaveLength(9);
    expect((swatches[0] as HTMLElement).style.background).toBe("rgb(11, 20, 28)");
    expect(within(card).getByTestId("thread-theme-summary").textContent).toMatch(/^1 pinned · (contrast ok|\d+ contrast issues?)$/);
  });

  it("Undo runs the save's undo and turns into Undone once used; Edit opens the editor on the theme", async () => {
    undos(lasting("u-1"));
    show({ file: OCEAN, applied: true, previous: "catppuccin-mocha", undoId: "u-1" });
    const [card] = cards();
    if (!card) throw new Error("no card");
    const undo = undoOf(card);
    expect(undo?.textContent).toBe("Undo");
    expect(await tipOf(card)).toBe("Back to Catppuccin Mocha");
    fireEvent.click(undo as HTMLButtonElement);
    expect(ran()).toEqual([["undo.run", { undo: "u-1" }]]);
    // Used: it leaves the list, and the card's item says undone.
    cleanup();
    undos();
    show({ file: OCEAN, applied: true, previous: "catppuccin-mocha", undoId: "u-1", undone: true });
    const [again] = cards();
    if (!again) throw new Error("no card");
    expect(undoOf(again)?.textContent).toBe("Undone");
    expect(undoOf(again)?.disabled).toBe(true);
    fireEvent.click(within(again).getByTestId("thread-theme-edit"));
    expect(ran().at(-1)).toEqual(["theme.open", { theme: "ocean-dusk" }]);
  });

  it("a card saved without applying offers Apply, which sets the slot; then the badge shows instead", () => {
    show({ file: LATTE, applied: false });
    const [card] = cards();
    if (!card) throw new Error("no card");
    expect(within(card).queryByTestId("thread-theme-applied")).toBeNull();
    const apply = within(card).getByTestId("thread-theme-apply");
    expect(apply.textContent).toBe("Apply");
    fireEvent.click(apply);
    expect(ran()).toEqual([["theme.set", { theme: "latte-softer" }]]);
    slots({ "appearance.theme_light": "latte-softer" });
    expect(within(card).getByTestId("thread-theme-applied").textContent).toBe("applied");
    expect(within(card).queryByTestId("thread-theme-apply")).toBeNull();
  });

  it("Undo follows where the undo stands: hidden once moved on, Undone once back, disabled with why once gone", async () => {
    undos(lasting("u-1"));
    show({ file: OCEAN, applied: true, previous: "ocean-dusk", undoId: "u-1" });
    const [card] = cards();
    if (!card) throw new Error("no card");
    expect(undoOf(card)?.textContent).toBe("Undo");
    // Its own colours back: "Undo" says it all, so no tooltip (a Tip without a label marks no data-tip).
    expect(within(card).getByTestId("thread-theme-undo-tip").hasAttribute("data-tip")).toBe(false);
    undos(lasting("u-1", "moved", "the dark theme is Nord now"));
    expect(undoOf(card)).toBeNull();
    undos(lasting("u-1"));
    expect(undoOf(card)?.disabled).toBe(false);
    undos(lasting("u-1", "as-before", "Ocean Dusk has its previous colors again"));
    expect(undoOf(card)?.textContent).toBe("Undone");
    undos(lasting("u-1", "gone", "the previous colors of Ocean Dusk are no longer kept"));
    expect(undoOf(card)?.disabled).toBe(true);
    expect(undoOf(card)?.dataset.undo).toBe("gone");
    expect(await tipOf(card)).toBe("The previous colors of Ocean Dusk are no longer kept");
  });

  it("a card without an undo (nothing to put back, or from before undos) has no Undo", () => {
    show({ file: OCEAN, applied: true, previous: "github-dark" }, { file: NORD_COPY, applied: true, previous: "ocean-dusk", undoId: "u-9" });
    const [old, unlisted] = cards();
    if (!old || !unlisted) throw new Error("no cards");
    expect(undoOf(old)).toBeNull();
    // Its undo is not in the list (it ended): no Undo either.
    expect(undoOf(unlisted)).toBeNull();
  });
});

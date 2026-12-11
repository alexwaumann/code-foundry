import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EFFORT_CHOICES, PERMISSION_CHOICES } from "@/lib/compose";
import { useSettingsStore } from "@/stores/settings";
import { ModelControls, type ModelControlsProps } from "./ModelControls";

/**
 * The composers' model pill and popover on its own: its face, the stops' order and words,
 * what each pick sends, staying open, closing, the keyboard and the disabled pill. The two
 * composers' tests cover what they do with a pick; compose.spec.ts and
 * composer-controls.spec.ts what needs a browser.
 */

const TID = "controls";
const CHOICES = [
  { value: "claude-opus-5-5[1m]", label: "Opus 5.5" },
  { value: "claude-sonnet-5-5[1m]", label: "Sonnet 5.5" },
  { value: "claude-haiku-5-5[1m]", label: "Haiku 5.5" },
  { value: "claude-4.5-haiku[1m]", label: "Haiku 4.5" },
];
const label = (choices: readonly { value: string; label: string }[], v: string) => choices.find((c) => c.value === v)?.label ?? "";

let props: ModelControlsProps;

function show(over: Partial<ModelControlsProps> = {}) {
  props = {
    model: "claude-sonnet-5-5[1m]",
    effort: "medium",
    permission: "auto",
    onModel: vi.fn(),
    onEffort: vi.fn(),
    onPermission: vi.fn(),
    focusAfter: vi.fn(),
    "data-testid": TID,
    ...over,
  };
  return render(<ModelControls {...props} />);
}

const pill = () => screen.getByTestId(TID);
const popover = () => screen.queryByTestId(`${TID}-popover`);
const track = (name: "model" | "effort" | "permission") => within(screen.getByTestId(`${TID}-${name}`));
const radios = (name: "model" | "effort" | "permission") => track(name).getAllByRole("radio");
const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function open(): Promise<HTMLElement> {
  act(() => {
    fireEvent.click(pill());
  });
  const p = await screen.findByTestId(`${TID}-popover`);
  await tick();
  return p;
}

beforeEach(() => {
  useSettingsStore.setState({ modelChoices: CHOICES });
});

afterEach(cleanup);

describe("the pill's face", () => {
  it("the Claude mark, the model, the reasoning level in regular weight, a rule, the mode's icon and name, a chevron", () => {
    show();
    const slot = (s: string) => pill().querySelector(`[data-slot="${s}"]`);
    expect(slot("face-model")?.textContent).toBe("Sonnet 5.5");
    expect(slot("face-effort")?.textContent).toBe(label(EFFORT_CHOICES, "medium"));
    expect(slot("face-effort")?.className).toContain("font-normal");
    expect(slot("face-permission")?.textContent).toBe(label(PERMISSION_CHOICES, "auto"));
    expect(pill().querySelector(".lucide-shield-check")).not.toBeNull();
    expect(pill().querySelector(".lucide-chevron-down")).not.toBeNull();
    expect(pill().getAttribute("aria-label")).toBe(`Model: Sonnet 5.5, Reasoning: ${label(EFFORT_CHOICES, "medium")}, Permission mode: ${label(PERMISSION_CHOICES, "auto")}`);
  });

  it.each([
    ["supervised", "lucide-lock"],
    ["accept-edits", "lucide-pencil"],
    ["auto", "lucide-shield-check"],
  ])("%s has the %s icon", (permission, icon) => {
    show({ permission });
    const face = pill().querySelector('[data-slot="face-permission"]');
    expect(face?.previousElementSibling?.classList.contains(icon)).toBe(true);
  });

  it("a thread's unset values: Default for the model and the mode (a plain shield), no reasoning level", () => {
    show({ model: "", effort: "", permission: "" });
    expect(pill().querySelector('[data-slot="face-model"]')?.textContent).toBe("Default");
    expect(pill().querySelector('[data-slot="face-effort"]')).toBeNull();
    expect(pill().querySelector('[data-slot="face-permission"]')?.textContent).toBe("Default");
    expect(pill().querySelector(".lucide-shield")).not.toBeNull();
    expect(pill().getAttribute("aria-label")).toBe("Model: Default, Permission mode: Default");
  });

  it("disabled: it does not open", async () => {
    show({ disabled: true });
    expect(pill().hasAttribute("disabled")).toBe(true);
    fireEvent.click(pill());
    await tick();
    expect(popover()).toBeNull();
  });
});

describe("the popover", () => {
  it("three sections in order, each a radiogroup: models smallest to largest with a word each, the reasoning levels, the modes with their icons and the picked one's hint", async () => {
    show({ permission: "accept-edits" });
    const p = await open();
    expect([...p.querySelectorAll(".text-overline")].map((h) => h.textContent)).toEqual(["Model", "Reasoning", "Permission mode"]);
    expect(within(p).getAllByRole("radiogroup").map((g) => g.getAttribute("aria-label"))).toEqual(["Model", "Reasoning", "Permission mode"]);
    expect(radios("model").map((r) => r.textContent)).toEqual(["Haiku 4.5", "Haiku 5.5", "Sonnet 5.5", "Opus 5.5"]);
    const words = screen.getByTestId(`${TID}-model-words`);
    expect([...words.children].map((w) => w.textContent)).toEqual(["Fast", "Fast", "Balanced", "Smartest"]);
    // The picked model's word is the bright one.
    expect([...words.children].map((w) => w.hasAttribute("data-on"))).toEqual([false, false, true, false]);
    expect(radios("effort").map((r) => r.textContent)).toEqual(EFFORT_CHOICES.map((c) => c.label));
    expect(radios("permission").map((r) => r.textContent)).toEqual(PERMISSION_CHOICES.map((c) => c.label));
    // Each mode's icon before its label, as on the pill.
    expect(radios("permission").map((r) => [...(r.querySelector("svg")?.classList ?? [])].find((k) => k.startsWith("lucide-") && k !== "lucide-icon"))).toEqual(["lucide-lock", "lucide-pencil", "lucide-shield-check"]);
    const hint = screen.getByTestId(`${TID}-hint`);
    expect(hint.textContent).toBe(label(PERMISSION_CHOICES.map((c) => ({ value: c.value, label: c.hint })), "accept-edits"));
    expect(screen.getByTestId(`${TID}-permission`).getAttribute("aria-describedby")).toBe(hint.id);
    // The picked stop of each track is checked.
    expect(within(p).getAllByRole("radio", { checked: true }).map((r) => r.textContent)).toEqual(["Sonnet 5.5", label(EFFORT_CHOICES, "medium"), label(PERMISSION_CHOICES, "accept-edits")]);
  });

  it("a thread's unset value: no stop checked on that track, no hint", async () => {
    show({ model: "", effort: "", permission: "" });
    const p = await open();
    expect(within(p).queryAllByRole("radio", { checked: true })).toHaveLength(0);
    expect(screen.getByTestId(`${TID}-hint`).textContent).toBe("");
  });

  it("each pick sends its value and keeps it open", async () => {
    show();
    await open();
    fireEvent.click(track("model").getByRole("radio", { name: "Opus 5.5" }));
    expect(props.onModel).toHaveBeenCalledWith("claude-opus-5-5[1m]");
    fireEvent.click(track("effort").getByRole("radio", { name: label(EFFORT_CHOICES, "high") }));
    expect(props.onEffort).toHaveBeenCalledWith("high");
    fireEvent.click(track("permission").getByRole("radio", { name: label(PERMISSION_CHOICES, "supervised") }));
    expect(props.onPermission).toHaveBeenCalledWith("supervised");
    await tick();
    expect(popover()).not.toBeNull();
    expect(props.focusAfter).not.toHaveBeenCalled();
  });

  it.each([
    ["Enter", () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" })],
    ["Escape", () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" })],
    [
      "a click outside",
      () => {
        // Radix waits for the click that follows the press before it dismisses.
        fireEvent.pointerDown(document.body, { button: 0 });
        fireEvent.click(document.body);
      },
    ],
  ])("%s closes it and hands focus to the prompt", async (_, act_) => {
    show();
    await open();
    act(() => {
      act_();
    });
    await tick();
    expect(popover()).toBeNull();
    expect(props.focusAfter).toHaveBeenCalled();
    expect(props.onModel).not.toHaveBeenCalled();
  });

  it("opens on the model track's picked stop; Tab and Shift+Tab move between the tracks' picked stops and wrap", async () => {
    show({ effort: "high", permission: "supervised" });
    await open();
    const focused = () => document.activeElement?.textContent;
    expect(focused()).toBe("Sonnet 5.5");
    const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab", shiftKey });
    tab();
    expect(focused()).toBe(label(EFFORT_CHOICES, "high"));
    tab();
    expect(focused()).toBe(label(PERMISSION_CHOICES, "supervised"));
    tab();
    expect(focused()).toBe("Sonnet 5.5");
    tab(true);
    expect(focused()).toBe(label(PERMISSION_CHOICES, "supervised"));
    expect(popover()).not.toBeNull();
  });

  it("the arrows move and pick within a track", async () => {
    show();
    await open();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowRight" });
    await tick();
    expect(document.activeElement?.textContent).toBe("Opus 5.5");
    expect(props.onModel).toHaveBeenCalledWith("claude-opus-5-5[1m]");
    expect(popover()).not.toBeNull();
  });

  it("ArrowDown on the pill opens it", async () => {
    show();
    pill().focus();
    fireEvent.keyDown(pill(), { key: "ArrowDown" });
    expect(await screen.findByTestId(`${TID}-popover`)).not.toBeNull();
  });
});

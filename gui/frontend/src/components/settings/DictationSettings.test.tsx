import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmationView } from "@/api/command";
import type { SettingFieldView, SettingsSchemaView } from "@/api/settings";

vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));

// The dictation.* commands go to the daemon; dictation.model.remove asks first, as the daemon's does.
class NeedsConfirm extends Error {
  constructor(readonly confirm: ConfirmationView) {
    super(confirm.message);
  }
}
const REMOVE_CONFIRM = "Remove the dictation model? Dictation stops until you download it again (about 0.9 GB).";
const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  listCommands: () => Promise.resolve([]),
  confirmationOf: (err: unknown) => (err instanceof NeedsConfirm ? err.confirm : null),
}));
const saveSettings = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true as const })));
vi.mock("@/stores/settings", async (orig) => ({ ...(await orig<typeof import("@/stores/settings")>()), saveSettings }));

const { fakeDictation, dictationSnap } = await import("@/test/dictation");
const { useSettingsStore } = await import("@/stores/settings");
const { resetDictationForTests, useDictationStore } = await import("@/stores/dictation");
const { SettingsSection } = await import("./SectionCard");
const { ALLOW_ADVICE_MS } = await import("./DictationSettings");
const { ConfirmDialog } = await import("@/components/confirm/ConfirmDialog");

// The daemon's schema for Settings › Dictation (internal/store/settings/schema.go).
const field: SettingFieldView = {
  key: "dictation.enabled",
  title: "Dictation",
  type: "bool",
  description: "Adds a microphone button to every composer.",
  group: "dictation",
  enumValues: [],
  enumLabels: [],
  enumDescriptions: [],
  enumExamples: [],
  defaultValue: "false",
  restartRequired: false,
  min: 0,
  max: 0,
  placeholder: "",
  page: "dictation",
  section: "dictation",
  unit: "",
  dependsOn: "",
  dependsOnValue: "",
  row: "",
};
const anywhere: SettingFieldView = { ...field, key: "dictation.anywhere", title: "Dictate anywhere", dependsOn: field.key };
const holdKey: SettingFieldView = { ...field, key: "dictation.hold_key", title: "Hold key", type: "enum", enumValues: ["left", "right", "either", "both"], enumLabels: ["Left ⌥", "Right ⌥", "Either ⌥", "Both ⌥"], defaultValue: "either", dependsOn: field.key };
const microphone: SettingFieldView = { ...field, key: "dictation.microphone", title: "Microphone", type: "string", description: "Follows the input chosen in System Settings.", defaultValue: "", dependsOn: field.key };
const handsFree: SettingFieldView = { ...field, key: "dictation.hands_free", title: "Double-tap for hands-free", defaultValue: "true", dependsOn: field.key };
const avoid: SettingFieldView = { ...field, key: "dictation.avoid_bluetooth", title: "Avoid Bluetooth microphones", defaultValue: "true", dependsOn: field.key };
const sounds: SettingFieldView = { ...field, key: "dictation.sounds", title: "Sounds", defaultValue: "true", dependsOn: field.key };
const otherAudio: SettingFieldView = { ...field, key: "dictation.other_audio", title: "Other audio", type: "enum", enumValues: ["do-nothing", "lower"], enumLabels: ["Leave as is", "Lower volume"], defaultValue: "do-nothing", dependsOn: field.key };
const cleanUp: SettingFieldView = { ...field, key: "dictation.clean_up", title: "Clean up what you say", defaultValue: "true", dependsOn: field.key };
const projectNames: SettingFieldView = { ...field, key: "dictation.project_names", title: "Use project names", defaultValue: "true", dependsOn: field.key };
const learn: SettingFieldView = { ...field, key: "dictation.learn_corrections", title: "Learn from corrections", defaultValue: "true", dependsOn: field.key };
const symbols: SettingFieldView = { ...field, key: "dictation.spoken_symbols", title: "Spoken symbols", dependsOn: field.key };
const formatting: SettingFieldView = { ...field, key: "dictation.spoken_formatting", title: "Spoken formatting", defaultValue: "true", dependsOn: field.key };
const pasteLast: SettingFieldView = { ...field, key: "keybindings.dictation.paste-last", title: "Paste Last Dictation", type: "keybinding", defaultValue: "alt+shift+v", page: "keybindings", section: "dictation" };
const section = { id: "dictation", title: "Dictation", description: "Speak into any composer. Transcribed on this Mac with Whisper; audio never leaves it." };
const schema: SettingsSchemaView = { groups: [], fields: [field, anywhere, holdKey, microphone, sounds, otherAudio, cleanUp, learn, projectNames, handsFree, avoid, symbols, formatting, pasteLast], pages: [{ id: "dictation", title: "Dictation", description: "", sections: [section] }] };

const M1 = { chip: "Apple M1 Pro", memoryBytes: 16 * 2 ** 30, m1Family: true };
const NO_MODEL = { downloaded: false, sizeBytes: 874_188_075 };

function setEnabled(on: boolean): void {
  useSettingsStore.setState({ snapshot: { values: { "dictation.enabled": String(on) }, path: "/Users/me/.code-foundry/settings.toml", revision: 1, loadError: "", issues: [], restartPending: [] } });
}

/** Publishes a snapshot (and the matching setting) and waits for the store to have it. */
async function publish(s: ReturnType<typeof dictationSnap>): Promise<void> {
  await act(async () => {
    setEnabled(s.enabled);
    fakeDictation.publish(s);
    await vi.waitFor(() => {
      expect(useDictationStore.getState().snapshot).toBe(s);
    });
  });
}

async function mount(s: ReturnType<typeof dictationSnap>) {
  setEnabled(s.enabled);
  useSettingsStore.setState({ schema });
  fakeDictation.publish(s);
  render(
    <>
      <SettingsSection schema={schema} pageId="dictation" section={{ section, fields: schema.fields.filter((f) => f.page === "dictation") }} />
      <ConfirmDialog />
    </>,
  );
  const sec = document.querySelector<HTMLElement>('[data-section="dictation"]');
  if (!sec) throw new Error("no section");
  // The section holds the Watch: the first snapshot arrives a tick later.
  await vi.waitFor(() => {
    expect(within(sec).getByTestId("dictation-model-row").getAttribute("data-state")).toBe(s.state);
  });
  const toggle = sec.querySelector<HTMLElement>('[data-setting="dictation.enabled"]');
  if (!toggle) throw new Error("no toggle row");
  return { sec, toggle, model: within(sec).getByTestId("dictation-model-row") };
}

function invoked(): string[] {
  return invokeCommand.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
});
afterEach(() => {
  cleanup();
  resetDictationForTests();
  fakeDictation.reset();
  vi.clearAllMocks();
});

describe("Settings › Dictation", () => {
  it("Advanced is closed under the card, opens a card of its own, and goes while dictation is off", async () => {
    const { sec } = await mount(dictationSnap());
    const toggle = within(sec).getByTestId("settings-advanced-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Advanced");
    // After the card, past the Model row.
    expect(sec.querySelector('[data-testid="dictation-model-row"]')?.parentElement?.nextElementSibling?.contains(toggle)).toBe(true);
    expect(sec.querySelector('[data-setting="dictation.spoken_symbols"]')).toBeNull();
    // An everyday row stays in the card.
    expect(sec.querySelector('[data-setting="dictation.clean_up"]')).not.toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const card = within(sec).getByTestId("settings-advanced");
    expect([...card.querySelectorAll("[data-setting]")].map((r) => r.getAttribute("data-setting"))).toEqual(["dictation.hands_free", "dictation.avoid_bluetooth", "dictation.spoken_symbols", "dictation.spoken_formatting"]);
    expect(within(card).getAllByRole("switch").map((s) => s.getAttribute("aria-checked"))).toEqual(["true", "true", "false", "true"]);
    expect(card.querySelector('[data-testid="dictation-model-row"]')).toBeNull();

    fireEvent.click(toggle);
    expect(sec.querySelector('[data-setting="dictation.spoken_symbols"]')).toBeNull();

    await publish(dictationSnap({ enabled: false, state: "disabled" }));
    expect(within(sec).queryByTestId("settings-advanced-toggle")).toBeNull();
    expect(sec.querySelector('[data-setting="dictation.clean_up"]')).toBeNull();
  });

  it("has the keybinding of paste last, which saves as the Keybindings page's does, while dictation is on", async () => {
    const { sec } = await mount(dictationSnap());
    const row = sec.querySelector<HTMLElement>('[data-setting="keybindings.dictation.paste-last"]');
    if (!row) throw new Error("no row");
    expect(row.textContent).toContain("Paste the last dictation again");
    expect(row.textContent).toContain("⌥⇧V");
    expect(row.textContent).toContain("Tap it in Code Foundry");
    act(() => {
      useSettingsStore.setState((s) => ({ snapshot: s.snapshot && { ...s.snapshot, values: { ...s.snapshot.values, "dictation.anywhere": "true" } } }));
    });
    expect(row.textContent).toContain("Tap it in any app");
    await publish(dictationSnap({ enabled: false, state: "disabled" }));
    expect(sec.querySelector('[data-setting="keybindings.dictation.paste-last"]')).toBeNull();
  });

  it("Vocabulary stands right before Learn from corrections, and both go while dictation is off", async () => {
    const { sec } = await mount(dictationSnap());
    const learning = () => sec.querySelector('[data-setting="dictation.learn_corrections"]');
    expect(learning()?.previousElementSibling).toBe(within(sec).getByTestId("dictation-vocabulary"));
    await publish(dictationSnap({ enabled: false, state: "disabled" }));
    expect([learning(), within(sec).queryByTestId("dictation-vocabulary")]).toEqual([null, null]);
  });

  describe("the Microphone row", () => {
    const mac = { uid: "mac", name: "MacBook Pro Microphone", transport: "built_in" };
    const pods = { uid: "pods", name: "AirPods Pro", transport: "bluetooth" };
    const shure = { uid: "shure", name: "Shure MV7", transport: "usb" };
    const facts = { state: "plain" as const, listeningName: "", defaultName: "", chosenName: "" };
    const row = (sec: HTMLElement) => {
      const r = sec.querySelector<HTMLElement>('[data-setting="dictation.microphone"]');
      if (!r) throw new Error("no row");
      return r;
    };
    const setMicrophone = (uid: string) => {
      useSettingsStore.setState((s) => ({ snapshot: s.snapshot && { ...s.snapshot, values: { ...s.snapshot.values, "dictation.microphone": uid } } }));
    };

    it("says what it does, and follows the host's reports", async () => {
      const { sec } = await mount(dictationSnap());
      expect(row(sec).textContent).toContain("Follows the input chosen in System Settings.");
      expect(within(row(sec)).getByRole("combobox").textContent).toBe("System default");

      await publish(dictationSnap({ microphone: { ...facts, state: "avoiding", devices: [mac, pods], listeningName: mac.name, defaultName: pods.name } }));
      expect(row(sec).textContent).toContain("AirPods Pro are Bluetooth, so Code Foundry listens to MacBook Pro Microphone.");
      expect(within(row(sec)).getByRole("combobox").textContent).toBe("System default");
    });

    it("a named microphone shows by name, and one that is away stays named", async () => {
      const { sec } = await mount(dictationSnap({ microphone: { ...facts, state: "named", devices: [mac, shure], chosenName: shure.name } }));
      await act(async () => {
        setMicrophone("shure");
        await Promise.resolve();
      });
      expect(row(sec).textContent).toContain("Always listens to this microphone while it is connected.");
      expect(within(row(sec)).getByRole("combobox").getAttribute("data-value")).toBe("shure");

      await act(async () => {
        fakeDictation.publish(dictationSnap({ microphone: { ...facts, state: "missing", devices: [mac], chosenName: shure.name } }));
        await vi.waitFor(() => {
          expect(useDictationStore.getState().snapshot?.microphone?.state).toBe("missing");
        });
      });
      expect(row(sec).textContent).toContain("Shure MV7 isn’t connected, so Code Foundry is using the system default.");
    });
  });

  it("off without the model: Needs the model, Download starts it, and when it finishes the size, the switch on and Ready", async () => {
    const { sec, toggle, model } = await mount(dictationSnap({ enabled: false, state: "disabled", model: NO_MODEL }));
    expect(within(sec).getByRole("heading", { name: "Dictation" })).not.toBeNull();
    expect(sec.textContent).toContain("Speak into any composer. Transcribed on this Mac with Whisper; audio never leaves it.");
    expect(toggle.textContent).toContain("Adds a microphone button to every composer. Needs the model below.");
    expect(within(toggle).queryByTestId("dictation-chip")).toBeNull();
    expect(model.textContent).toContain("Whisper Large v3 Turbo, English. Downloaded once, kept in ~/.code-foundry/dictation.");
    expect(model.textContent).not.toContain("leaves this Mac");
    expect(within(model).getByTestId("dictation-mac").textContent).toBe("This Mac: Apple M4 Pro · 48 GB");
    expect(within(model).queryByTestId("dictation-m1")).toBeNull();

    fireEvent.click(within(model).getByTestId("dictation-download-button"));
    expect(invoked()).toEqual(["dictation.model.download"]);
    await publish(dictationSnap({ enabled: false, state: "downloading", model: { ...NO_MODEL, download: { receivedBytes: 1_000_000, totalBytes: 874_188_075, bytesPerSecond: 0 } } }));
    expect(within(model).getByTestId("dictation-progress")).not.toBeNull();
    expect(model.textContent).toContain("Downloading. Dictation turns on when it finishes.");

    // The daemon turns the setting on when the download finishes.
    await publish(dictationSnap());
    expect(within(model).getByTestId("dictation-size").textContent).toBe("874 MB on disk");
    expect(within(toggle).getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(within(toggle).getByTestId("dictation-chip").textContent).toBe("Ready");
    expect(toggle.textContent).not.toContain("Needs the model below.");
  });

  it("the switch without the model downloads instead of turning on", async () => {
    const { sec, toggle } = await mount(dictationSnap({ enabled: false, state: "disabled", model: NO_MODEL }));
    fireEvent.click(within(toggle).getByRole("switch"));
    expect(invoked()).toEqual(["dictation.model.download"]);
    expect(saveSettings).not.toHaveBeenCalled();
    await publish(dictationSnap({ enabled: false, state: "downloading", model: { ...NO_MODEL, download: { receivedBytes: 0, totalBytes: 874_188_075, bytesPerSecond: 0 } } }));
    expect(within(sec).getByTestId("dictation-download")).not.toBeNull();
    // While it downloads the switch does nothing more (dictation turns on by itself).
    fireEvent.click(within(toggle).getByRole("switch"));
    expect(invoked()).toEqual(["dictation.model.download"]);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("a failed download says so once, a line per source", async () => {
    const message = "Download failed:\nGitHub: gh is not logged in (run gh auth login)\nhuggingface.co: the server answered 403 Forbidden";
    const { sec } = await mount(dictationSnap({ enabled: false, state: "disabled", model: NO_MODEL, error: message }));
    const errors = within(sec).getAllByTestId("dictation-download-error");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.textContent).toBe(message);
    // The lines show as lines.
    expect(errors[0]?.className).toContain("whitespace-pre-line");
  });

  it("downloading: progress, speed and Cancel", async () => {
    const { sec } = await mount(dictationSnap({ enabled: false, state: "downloading", model: { ...NO_MODEL, download: { receivedBytes: 557_000_000, totalBytes: 874_188_075, bytesPerSecond: 11_000_000 } } }));
    expect(within(sec).getByTestId("dictation-progress").textContent).toBe("557 MB of 874 MB · 11 MB/s");
    fireEvent.click(within(sec).getByTestId("dictation-cancel"));
    expect(invoked()).toEqual(["dictation.model.remove"]);
    await publish(dictationSnap({ enabled: false, state: "disabled", model: NO_MODEL }));
    expect(within(sec).getByTestId("dictation-download-button").textContent).toBe("Download · 0.9 GB");
  });

  it("on an M1: the chip, the warning, unloaded, the engine's failure, Remove confirms", async () => {
    const { sec } = await mount(dictationSnap({ hardware: M1 }));
    const chip = () => within(sec).getByTestId("dictation-chip");
    expect(chip().textContent).toBe("Ready");
    expect(within(sec).getByTestId("dictation-mac").textContent).toBe("This Mac: Apple M1 Pro · 16 GB");
    expect(within(sec).getByTestId("dictation-m1").textContent).toBe(
      "On an M1 each phrase takes a few seconds to appear, and the model uses about 1.2 GB while loaded. Newer M-series chips are much quicker.",
    );
    await publish(dictationSnap({ hardware: M1, state: "unloaded" }));
    expect(chip().textContent).toBe("Unloaded · reloads when you dictate");
    await publish(dictationSnap({ hardware: M1, state: "error", error: "the engine exited 3 times in a row: signal: killed" }));
    expect(chip().textContent).toBe("the engine exited 3 times in a row: signal: killed");
    expect(chip().getAttribute("data-state")).toBe("error");
    // The engine's failure is the chip's, not the Model row's.
    expect(within(sec).queryByTestId("dictation-download-error")).toBeNull();

    await publish(dictationSnap());
    invokeCommand.mockRejectedValueOnce(new NeedsConfirm({ command: "dictation.model.remove", title: "Remove Dictation Model", message: REMOVE_CONFIRM }));
    fireEvent.click(within(sec).getByTestId("dictation-remove"));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("Remove the dictation model?");
    fireEvent.click(screen.getByTestId("confirm-ok"));
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledTimes(2);
    });
    expect(invokeCommand).toHaveBeenLastCalledWith("dictation.model.remove", expect.anything(), {}, undefined, { confirmed: true });
    await publish(dictationSnap({ model: { downloaded: false } }));
    expect(within(sec).getByTestId("dictation-download-button")).not.toBeNull();
  });
});

describe("the hold key's permission row", () => {
  const access = (o: Partial<{ granted: boolean; tapSilent: boolean; paused: boolean; listName: string }> = {}) => ({
    granted: false,
    tapSilent: false,
    paused: false,
    listName: "Device Control and Data Access",
    executable: "/Users/me/.code-foundry/app/Code Foundry",
    ...o,
  });
  const row = (sec: HTMLElement) => sec.querySelector<HTMLElement>('[data-testid="dictation-access-row"]');

  it.each([
    ["dictation off", dictationSnap({ enabled: false, state: "disabled", accessibility: access() })],
    ["no host has reported", dictationSnap()],
  ])("is not there with %s", async (_name, snap) => {
    const { sec } = await mount(snap);
    expect(row(sec)).toBeNull();
  });

  it("not granted: names the list by what the host said, and Allow runs dictation.allow", async () => {
    const { sec } = await mount(dictationSnap({ accessibility: access() }));
    const r = row(sec);
    expect(r?.getAttribute("data-state")).toBe("ask");
    expect(r?.textContent).toContain("Privacy & Security › Device Control and Data Access");
    fireEvent.click(screen.getByTestId("dictation-allow"));
    await vi.waitFor(() => {
      expect(invoked()).toEqual(["dictation.allow"]);
    });
  });

  it("the grant arriving moves it on by itself", async () => {
    const { sec } = await mount(dictationSnap({ accessibility: access() }));
    await publish(dictationSnap({ accessibility: access({ granted: true }) }));
    expect(row(sec)?.getAttribute("data-state")).toBe("allowed");
    expect(within(sec).getByTestId("dictation-access-chip").textContent).toBe("Allowed");
    expect(screen.queryByTestId("dictation-allow")).toBeNull();
  });

  it("still ungranted a while after Allow: remove the entry and add it again, with the path", async () => {
    const { sec } = await mount(dictationSnap({ accessibility: access() }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      fireEvent.click(screen.getByTestId("dictation-allow"));
      expect(row(sec)?.getAttribute("data-state")).toBe("ask");
      act(() => {
        vi.advanceTimersByTime(ALLOW_ADVICE_MS - 1);
      });
      expect(row(sec)?.getAttribute("data-state")).toBe("ask");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(row(sec)?.getAttribute("data-state")).toBe("stuck");
      const text = row(sec)?.textContent ?? "";
      expect(text).toContain("remove it with −");
      expect(text).toContain("add it back with +");
      expect(text).toContain("app/Code Foundry");
      // Allow is still there: the prompt adds the fresh entry again.
      expect(screen.getByTestId("dictation-allow")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("paused: says so instead of that it is allowed, and Resume runs dictation.hold-key --paused=false", async () => {
    const { sec } = await mount(dictationSnap({ accessibility: access({ granted: true, paused: true }) }));
    expect(row(sec)?.getAttribute("data-state")).toBe("paused");
    expect(row(sec)?.textContent).toContain("Hold key paused");
    expect(screen.queryByTestId("dictation-allow")).toBeNull();
    expect(screen.queryByTestId("dictation-access-chip")).toBeNull();
    fireEvent.click(screen.getByTestId("dictation-resume"));
    await vi.waitFor(() => {
      expect(invoked()).toEqual(["dictation.hold-key"]);
    });
  });

  it("paused without the grant: the grant is what is missing", async () => {
    const { sec } = await mount(dictationSnap({ accessibility: access({ paused: true }) }));
    expect(row(sec)?.getAttribute("data-state")).toBe("ask");
  });

  it("granted but deaf: offers a restart through app.restart", async () => {
    const { sec } = await mount(dictationSnap({ accessibility: access({ granted: true, tapSilent: true }) }));
    expect(row(sec)?.getAttribute("data-state")).toBe("restart");
    expect(screen.queryByTestId("dictation-allow")).toBeNull();
    fireEvent.click(screen.getByTestId("dictation-access-restart"));
    await vi.waitFor(() => {
      expect(invoked()).toEqual(["app.restart"]);
    });
  });
});

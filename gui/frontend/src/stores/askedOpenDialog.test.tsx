import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));

const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { DialogButton, DialogButtons, DialogContent, DialogTitle } = await import("@/components/ui/dialog");
const { defineDialog } = await import("@/lib/openDialog");
const { closeAsked, openAsked } = await import("./askedDialog");
const { AskedAnswer, openAskedDialog, showAsked } = await import("./askedOpenDialog");
const { runCommandForResult } = await import("./commands");
const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");

/**
 * A caller's ask answered by a dialog that openDialog shows (stores/askedOpenDialog.ts): what the
 * daemon hears for each way it ends. A dialog's own run as the answer, a refusal it shows and a run
 * that outlives it are the merge dialog's (components/pr/MergeDialog.test.tsx); an opener's run of
 * what the dialog answered is the move picker's (components/thread/MovePicker.test.tsx).
 */
const Publish = defineDialog(() => (
  <DialogContent aria-describedby={undefined}>
    <DialogTitle>Publish</DialogTitle>
    <DialogButtons>
      <DialogButton onClick={() => undefined}>Publish</DialogButton>
    </DialogButtons>
  </DialogContent>
));

/** A dialog that says what it did for its caller, or the refusal it shows, as Request a Review does. */
const Request = defineDialog<{ asked: InstanceType<typeof AskedAnswer> | null }>(({ props }) => (
  <DialogContent aria-describedby={undefined}>
    <DialogTitle>Request</DialogTitle>
    <DialogButtons>
      <DialogButton onClick={() => props.asked?.showing("GitHub said no")}>Refused</DialogButton>
      <DialogButton onClick={() => props.asked?.did("kim")}>Asked kim</DialogButton>
    </DialogButtons>
  </DialogContent>
));

const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
const shown = () => screen.queryByRole("dialog");

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((done) => {
      setTimeout(done, 0);
    });
  });
}

function ask(params: Record<string, string>, props: () => undefined | string = () => undefined): void {
  act(() => {
    openAskedDialog(params, Publish, props);
  });
}

beforeEach(() => {
  resetDaemon();
  render(<AppDialogOutlet />);
});
afterEach(() => {
  cleanup();
});

describe("a caller's ask answered by an openDialog", () => {
  it("closed by the user: declined", async () => {
    ask({ id: "d1", window: "w1" });
    await settle();
    expect(shown()).not.toBeNull();
    fireEvent.keyDown(shown() as HTMLElement, { key: "Escape" });
    await settle();
    expect(shown()).toBeNull();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("asked again while it shows: busy, and the one open stays", async () => {
    ask({ id: "d1", window: "w1" });
    await settle();
    ask({ id: "d2", window: "w1" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "busy" }]);
    expect(shown()).not.toBeNull();
  });

  it("closed by the daemon, its caller gone: it goes, and nothing is answered", async () => {
    ask({ id: "d1", window: "w1" });
    await settle();
    act(() => {
      closeAsked({ id: "d1", window: "w1" });
    });
    await settle();
    expect(shown()).toBeNull();
    expect(answers()).toEqual([]);
  });

  it("that the window cannot show: declined with why, which the caller hears as unavailable", async () => {
    ask({ id: "d1", window: "w1" }, () => "the call named no pull request");
    await settle();
    expect(shown()).toBeNull();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: "the call named no pull request" }]);
  });

  it("for a thread (ack): shown at once, and its close answers nothing", async () => {
    ask({ id: "d1", window: "w1", ack: "true" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "shown" }]);
    fireEvent.keyDown(shown() as HTMLElement, { key: "Escape" });
    await settle();
    expect(answers()).toHaveLength(1);
  });

  it("closed by the user on a refusal it shows: refused with it; on what it did for the caller: done with that, ahead of a refusal", async () => {
    act(() => {
      openAskedDialog({ id: "d1", window: "w1" }, Request, (asked) => ({ asked }));
    });
    await settle();
    fireEvent.click(screen.getByText("Refused"));
    fireEvent.keyDown(shown() as HTMLElement, { key: "Escape" });
    await settle();
    act(() => {
      openAskedDialog({ id: "d2", window: "w1" }, Request, (asked) => ({ asked }));
    });
    await settle();
    fireEvent.click(screen.getByText("Refused"));
    fireEvent.click(screen.getByText("Asked kim"));
    fireEvent.keyDown(shown() as HTMLElement, { key: "Escape" });
    await settle();
    expect(answers()).toEqual([
      { dialog: "d1", window: "w1", answer: "refused", value: "GitHub said no" },
      { dialog: "d2", window: "w1", answer: "done", value: "kim" },
    ]);
  });

  it("resolved, it answers nothing: the opener's own run is the answer, and a refused one opens it again for the same ask", async () => {
    const Pick = defineDialog<undefined, string>(({ resolve }) => (
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Pick</DialogTitle>
        <DialogButtons>
          <DialogButton main onClick={() => { resolve("web"); }}>Pick</DialogButton>
        </DialogButtons>
      </DialogContent>
    ));
    // The opener runs what was picked with the caller's ask; a refused run answers nobody, so it asks again.
    const pickAndRun = async (answer: InstanceType<typeof AskedAnswer>): Promise<void> => {
      const r = await showAsked(Pick, undefined, answer);
      if (r?.status !== "resolved") return;
      const res = await runCommandForResult("thread.move", { project: r.data, ...answer.args }, { quiet: true });
      if (res === null) void pickAndRun(answer);
    };
    daemon.handlers.set("thread.move", () => {
      throw refuse("thread s-1 is already moving");
    });
    act(() => {
      openAsked({ id: "d1", window: "w1" }, () => false, (asked) => {
        if (asked) void pickAndRun(new AskedAnswer(asked));
        return null;
      });
    });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Pick" }));
    await settle();
    await settle();
    expect(shown()).not.toBeNull();
    daemon.handlers.delete("thread.move");
    fireEvent.click(screen.getByRole("button", { name: "Pick" }));
    await settle();
    expect(shown()).toBeNull();
    expect(invocationsOf("thread.move").map((i) => i.args)).toEqual([
      { project: "web", dialog: "d1", window: "w1" },
      { project: "web", dialog: "d1", window: "w1" },
    ]);
    expect(answers()).toEqual([]);
  });

  it("another window's: not shown here", async () => {
    ask({ id: "d1", window: "w2" });
    await settle();
    expect(shown()).toBeNull();
    expect(answers()).toEqual([]);
  });
});

describe("the dialog's own work (working)", () => {
  it("tells the caller it started and stopped, answers nothing by it, and says nothing once answered", async () => {
    const answer = new AskedAnswer({ id: "d1", window: "w1" });
    answer.working(true);
    answer.working(false);
    answer.closed();
    answer.working(true);
    await settle();
    expect(answers()).toEqual([
      { dialog: "d1", window: "w1", answer: "started" },
      { dialog: "d1", window: "w1", answer: "stopped" },
      { dialog: "d1", window: "w1", answer: "declined" },
    ]);
  });
});

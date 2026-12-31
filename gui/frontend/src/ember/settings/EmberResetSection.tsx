import { useEffect, useId, useRef, useState } from "react";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { resetEmber, reviewEmberReset, type EmberResetResult, type EmberResetReview } from "@/ember/api/emberReset";
import type { SettingSectionView } from "@/api/settings";
import { errorMessage } from "@/api/stream";
import { Flame } from "@/ember/components/Flame";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { notify } from "@/lib/notify";
import { openEmber, openEmberBoard } from "@/ember/stores/emberPanel";
import { openThread } from "@/stores/openThread";
import { closeSettings, useViewsStore } from "@/stores/views";

type ResetState =
  | { step: "confirm" | "blocked"; review: EmberResetReview }
  | { step: "resetting"; enabled: boolean }
  | { step: "error"; title: string; message: string };

const phrase = "RESET";

/** A row of what a reset deletes: its name, its count at the right, and a line under it. */
interface Row { label: string; count: number; detail?: string }

/**
 * What a reset deletes, by the review's counts: a row for each kind there is, none for a zero. The
 * chat's row says that no copy is kept, also of the chats that earlier versions kept at a reset.
 */
function inventory(review: EmberResetReview): Row[] {
  const { messages, earlierChats } = review;
  const earlier = `${String(earlierChats)} ${earlierChats === 1 ? "chat" : "chats"} that earlier resets kept`;
  const rows: Row[] = [
    { label: "Memories", count: review.memories },
    { label: "Requests", count: review.requests },
    { label: "Tasks", count: review.tasks },
    { label: "Follow-ups", count: review.followUps },
    { label: "Open questions", count: review.questions },
    { label: "Proposals", count: review.proposals },
    { label: "Timers", count: review.timers },
    messages > 0
      ? { label: "Messages in your chat", count: messages, detail: earlierChats > 0 ? `And ${earlier}. No copy is kept.` : "No copy is kept." }
      : { label: "Chats kept by earlier resets", count: earlierChats, detail: "No copy is kept." },
  ];
  return rows.filter((row) => row.count > 0);
}

function Confirmation({ review, onReset }: { review: EmberResetReview; onReset: (confirmation: string) => void }) {
  const [typed, setTyped] = useState("");
  const id = useId();
  const list = useId();
  const preserved = useId();
  const rows = inventory(review);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Reset Ember?</DialogTitle>
      </DialogHeader>
      <DialogBody>
        {/* The chat goes too, also when the list has no row for it; with no chat there is none to name. */}
        <DialogDescription>
          Ember forgets everything{review.threadId ? ", and your chat with Ember is deleted" : ""}. This cannot be undone{rows.length > 0 ? ":" : "."}
        </DialogDescription>
        {rows.length > 0 && (
          <ul id={list} className="divide-y divide-cf-border rounded-lg border border-cf-border">
            {rows.map(({ label, count, detail }) => (
              <li key={label} className="px-3 py-2">
                <div className="flex items-center gap-2.5">
                  {label}
                  <span className="ml-auto text-cf-text-muted tabular-nums">{count}</span>
                </div>
                {detail && <p className="text-caption">{detail}</p>}
              </li>
            ))}
          </ul>
        )}
        <p id={preserved} className="text-caption">
          Threads and files are not touched.{!review.enabled && " Ember stays off."}
        </p>
        <div className="grid gap-1.5">
          <label htmlFor={id} className="font-medium">Type {phrase} to confirm</label>
          <Input
            id={id}
            aria-describedby={rows.length > 0 ? `${list} ${preserved}` : preserved}
            data-testid="ember-reset-phrase"
            className="font-mono"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            value={typed}
            onChange={(event) => { setTyped(event.target.value); }}
          />
        </div>
      </DialogBody>
      <DialogButtons>
        <DialogClose asChild>
          <DialogButton>Cancel</DialogButton>
        </DialogClose>
        <DialogButton
          main
          destructive
          data-testid="ember-reset-confirm"
          disabled={typed !== phrase}
          onClick={() => { if (typed === phrase) onReset(typed); }}
        >
          Reset Ember
        </DialogButton>
      </DialogButtons>
    </>
  );
}

function Blocked({ review }: { review: EmberResetReview }) {
  const { blockers, enabled, threadId } = review;
  const single = blockers.length === 1;
  const worker = (id: string) => id !== "" && id !== threadId;
  const first = blockers[0];
  const target = single && first && worker(first.threadId) ? first.threadId : "";
  return (
    <>
      {/* Its own look, kept as the user likes it: the working mascot beside the title, the spinning rows. */}
      <div className="flex items-start gap-3">
        <Flame state="working" size="setting" />
        <div className="min-w-0 flex-1 space-y-1">
          <DialogTitle>Ember is still working</DialogTitle>
          <DialogDescription className="wrap-anywhere text-cf-text-secondary">
            {blockers.some((item) => item.threadId)
              ? `Finish or stop ${single ? "this task" : "these tasks"} before resetting Ember.`
              : "Wait for this work to finish before resetting Ember."}
          </DialogDescription>
        </div>
      </div>
      <ul className="my-4 divide-y divide-cf-warning/20 rounded-lg border border-cf-warning/30 bg-linear-to-r from-cf-warning-surface to-transparent">
        {blockers.map((item, i) => (
          <li key={i} className="flex items-center gap-3 px-3 py-2.5">
            <LoaderCircle aria-hidden className="size-4 shrink-0 text-cf-warning-text motion-safe:animate-spin" />
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="text-body-sm font-medium">{item.title}</p>
              <p className="mt-0.5 text-caption-sm">{item.detail}</p>
            </div>
            {!single && worker(item.threadId) && (
              <DialogClose asChild>
                <Button type="button" variant="outline" size="xs" aria-label={`View task ${item.title}`}
                  onClick={() => { closeSettings(); openThread(item.threadId); }}>
                  View task
                </Button>
              </DialogClose>
            )}
          </li>
        ))}
      </ul>
      <p className="text-body-sm text-cf-text-secondary">Nothing has been deleted. Reset won’t stop your workers or run automatically when work finishes.</p>
      <DialogButtons>
        <DialogClose asChild>
          <DialogButton>Cancel</DialogButton>
        </DialogClose>
        {(target || (enabled && threadId)) && (
          <DialogClose asChild>
            <DialogButton main data-testid="ember-reset-view-task" onClick={() => {
              closeSettings();
              if (target) openThread(target);
              else { openEmber(threadId); openEmberBoard(); }
            }}>
              {target ? "View task" : "View board"}
            </DialogButton>
          </DialogClose>
        )}
      </DialogButtons>
    </>
  );
}

function Resetting({ animate }: { animate: boolean }) {
  const [asleep, setAsleep] = useState(!animate);
  useEffect(() => {
    if (!animate) return;
    // Paint the awake pose before the setting flame's eyes close and its head nods.
    const timer = setTimeout(() => { setAsleep(true); }, 45);
    return () => { clearTimeout(timer); };
  }, [animate]);
  return (
    <div className="py-3 text-center" role="status">
      <Flame state="idle" size="setting" asleep={asleep} className="mb-3" />
      <DialogTitle>Resetting Ember…</DialogTitle>
      <DialogDescription className="mt-1">Clearing private data and canceling follow-ups.</DialogDescription>
    </div>
  );
}

/** Done is a message, not another dialog: the question closes and Settings stays where it was. */
function announce({ enabled, threadId }: EmberResetResult) {
  notify({
    level: "success",
    title: "Ember has been reset",
    description: enabled ? undefined : "It stays off until you turn it on.",
    action: enabled && threadId ? { label: "Open Ember", onClick: () => { closeSettings(); openEmber(threadId); } } : undefined,
  });
}

export function EmberResetSection({ section }: { section: SettingSectionView }) {
  const [state, setState] = useState<ResetState | null>(null);
  /** The review being read. The dialog opens on its answer, whole; a closed dialog drops it. */
  const reading = useRef<object | null>(null);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  async function reviewReset() {
    if (reading.current) return;
    const request = {};
    reading.current = request;
    setBusy(true);
    let next: ResetState;
    try {
      const review = await reviewEmberReset();
      next = { step: review.blockers.length ? "blocked" : "confirm", review };
    } catch (err) {
      next = { step: "error", title: "Couldn’t review reset", message: errorMessage(err) };
    }
    if (reading.current !== request) return;
    reading.current = null;
    setBusy(false);
    setState(next);
  }

  function close() {
    reading.current = null;
    setBusy(false);
    setState(null);
  }

  async function reset(review: EmberResetReview, confirmation: string) {
    setState({ step: "resetting", enabled: review.enabled });
    try {
      // Run immediately. A quick success lets the nod finish, a slow one waits for the daemon.
      const [result] = await Promise.all([
        resetEmber(review, confirmation),
        review.enabled ? new Promise<void>((resolve) => setTimeout(resolve, 1080)) : undefined,
      ]);
      setState(null);
      announce(result);
    } catch (err) {
      setState({ step: "error", title: "Couldn’t reset Ember", message: errorMessage(err) });
    }
  }

  return (
    <section className="@container mt-6" data-section={section.id} data-testid="settings-section" aria-label={section.title}>
      <h3 className="mb-2 ml-0.5 flex items-center gap-2 text-subheading text-cf-error-text">
        <TriangleAlert aria-hidden className="size-4" /> {section.title}
      </h3>
      <div className="flex flex-col gap-3 rounded-lg border border-cf-error/30 bg-cf-error/5 px-4 py-3 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4">
        <div className="max-w-[54ch]">
          <p className="text-body-sm text-cf-text-secondary">{section.description}</p>
          <p className="mt-1.5 text-caption-sm">Your threads and files stay. This can’t be undone.</p>
        </div>
        {/* Not disabled while it reads: it keeps the keyboard, and the question gives it back. */}
        <Button ref={trigger} type="button" variant="outline" size="sm" data-testid="ember-reset-review" aria-disabled={busy || undefined}
          onClick={() => { void reviewReset(); }}
          className="border-cf-error/45 bg-cf-surface-overlay text-cf-error-text hover:border-cf-error hover:bg-cf-error-surface hover:text-cf-error-text dark:border-cf-error/45 dark:bg-cf-surface-overlay dark:hover:bg-cf-error-surface">
          Review reset…
        </Button>
        <Dialog open={state !== null} onOpenChange={(open) => {
          if (!open && state?.step !== "resetting") close();
        }}>
          {state && (
            <DialogContent
              width={448}
              className="max-h-[calc(86vh-1rem)] overflow-y-auto motion-reduce:animate-none!"
              overlayClassName="motion-reduce:animate-none!"
              data-testid="ember-reset-dialog"
              data-step={state.step}
              onCloseAutoFocus={(event) => {
                // Back to Review reset…, which WebKit does not focus on a click; a task or the fresh chat
                // takes focus when leaving Settings.
                event.preventDefault();
                if (useViewsStore.getState().settingsOpen) trigger.current?.focus({ preventScroll: true });
              }}
            >
              {state.step === "blocked" && <Blocked review={state.review} />}
              {state.step === "confirm" && <Confirmation review={state.review} onReset={(typed) => { void reset(state.review, typed); }} />}
              {state.step === "resetting" && <Resetting animate={state.enabled} />}
              {state.step === "error" && (
                <>
                  <DialogHeader>
                    <DialogTitle>{state.title}</DialogTitle>
                  </DialogHeader>
                  <DialogDescription asChild>
                    <DialogNotice tone="error" className="wrap-anywhere">{state.message}</DialogNotice>
                  </DialogDescription>
                  <DialogButtons>
                    <DialogClose asChild>
                      <DialogButton>Cancel</DialogButton>
                    </DialogClose>
                    <DialogButton main data-testid="ember-reset-retry" aria-disabled={busy || undefined} onClick={() => { void reviewReset(); }}>
                      Review again
                    </DialogButton>
                  </DialogButtons>
                </>
              )}
            </DialogContent>
          )}
        </Dialog>
      </div>
    </section>
  );
}

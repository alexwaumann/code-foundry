import { useEffect, useId, useState, type ReactNode } from "react";
import { ArrowRight, Brain, CalendarClock, Layers, LoaderCircle, Trash2, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { resetEmber, reviewEmberReset, type EmberResetResult, type EmberResetReview } from "@/api/emberReset";
import type { SettingSectionView } from "@/api/settings";
import { errorMessage } from "@/api/stream";
import { Flame } from "@/components/ember/Flame";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { openEmber, openEmberBoard } from "@/stores/emberPanel";
import { openThread } from "@/stores/openThread";
import { closeSettings, useViewsStore } from "@/stores/views";

type ResetState =
  | { step: "loading" }
  | { step: "confirm" | "blocked"; review: EmberResetReview }
  | { step: "resetting"; enabled: boolean }
  | { step: "complete"; result: EmberResetResult }
  | { step: "error"; title: string; message: string };

const phrase = "RESET";

function Header({ heading, icon, children, complete = false }: { heading: string; icon?: ReactNode; children: ReactNode; complete?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      {icon ?? (
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg border border-cf-error/20 bg-cf-error-surface text-cf-error-text">
          <TriangleAlert aria-hidden className="size-5" />
        </span>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <DialogTitle>{heading}</DialogTitle>
        <DialogDescription className="wrap-anywhere text-cf-text-secondary">{children}</DialogDescription>
      </div>
      {!complete && (
        <DialogClose asChild>
          <Button type="button" variant="ghost" size="icon-xs" className="-mt-0.5 -mr-1 text-cf-text-muted" aria-label="Close confirmation">
            <X aria-hidden className="size-4" />
          </Button>
        </DialogClose>
      )}
    </div>
  );
}

function Actions({ children, done = false }: { children?: ReactNode; done?: boolean }) {
  return (
    <DialogFooter className="shrink-0 flex-wrap border-t border-cf-border px-4 py-3 sm:px-5">
      <DialogClose asChild>
        <Button type="button" variant="outline" size="sm" data-testid={done ? "ember-reset-done" : undefined} autoFocus={done && !children}>
          {done ? "Done" : "Cancel"}
        </Button>
      </DialogClose>
      {children}
    </DialogFooter>
  );
}

function count(n: number, one: string, many = one + "s") {
  return <><span className="font-semibold text-cf-error-text tabular-nums">{n}</span> {n === 1 ? one : many}</>;
}

function InventoryRow({ icon: Icon, heading, children }: { icon: LucideIcon; heading: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <Icon aria-hidden className="size-4 shrink-0 text-cf-text-muted" />
      <div>
        <p className="text-body-sm font-medium">{heading}</p>
        <p className="mt-0.5 text-caption-sm">{children}</p>
      </div>
    </li>
  );
}

const body = "min-h-0 overflow-y-auto overscroll-contain px-4 pt-5 pb-4 sm:px-5";

function Confirmation({ review, onReset }: { review: EmberResetReview; onReset: (confirmation: string) => void }) {
  const [typed, setTyped] = useState("");
  const id = useId();
  const inventory = useId();
  const preserved = useId();
  return (
    <>
      <div className={body}>
        <Header heading="Reset Ember?">This permanently clears Ember’s private data.</Header>
        <ul id={inventory} className="my-4 divide-y divide-cf-border rounded-lg border border-cf-border">
          <InventoryRow icon={Brain} heading={<>{count(review.memories, "memory", "memories")} and learned preferences</>}>
            Including corrections, summaries and recent context
          </InventoryRow>
          <InventoryRow icon={Layers} heading={<>{count(review.requests, "request")} and {count(review.tasks, "task")}</>}>
            Including work history, saved reviews, feedback and drafts
          </InventoryRow>
          <InventoryRow icon={CalendarClock} heading={<>{count(review.followUps, "scheduled follow-up")} and {count(review.questions, "open question")}</>}>
            Cancels all follow-ups, {count(review.proposals, "proposal")} and {count(review.timers, "timer")}.
          </InventoryRow>
        </ul>
        <div id={preserved} className="space-y-1.5 text-body-sm text-cf-text-secondary">
          {review.messages > 0 && (
            <p>
              <strong className="font-semibold text-cf-text">Your previous Ember chat stays in the archive.</strong>{" "}
              Its {review.messages} {review.messages === 1 ? "message" : "messages"} will be saved as read-only text. Ember won’t use it again.
            </p>
          )}
          <p>Your other threads, files, shared memory, settings and custom persona stay unchanged.{!review.enabled && " Ember will stay off."}</p>
        </div>
        <label htmlFor={id} className="mt-4 block text-body-sm">
          Type <code className="rounded-sm border border-cf-border-strong bg-cf-surface-sunken px-1 py-px text-code font-semibold">{phrase}</code> to confirm.{" "}
          <strong className="font-semibold">This can’t be undone.</strong>
        </label>
        <Input
          id={id}
          aria-describedby={`${inventory} ${preserved}`}
          data-testid="ember-reset-phrase"
          className="mt-2 h-9 bg-cf-surface font-mono tracking-wide placeholder:font-sans placeholder:tracking-normal"
          autoFocus
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Type RESET here"
          value={typed}
          onChange={(event) => { setTyped(event.target.value); }}
        />
      </div>
      <Actions>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          className="font-semibold disabled:bg-cf-error-surface! disabled:text-cf-error-text! disabled:opacity-70 dark:bg-cf-error dark:text-cf-error-foreground"
          data-testid="ember-reset-confirm"
          disabled={typed !== phrase}
          onClick={() => { if (typed === phrase) onReset(typed); }}
        >
          <Trash2 aria-hidden className="size-3.5" /> Reset Ember
        </Button>
      </Actions>
    </>
  );
}

function Blocked({ review, reduced }: { review: EmberResetReview; reduced: boolean }) {
  const { blockers, enabled, threadId } = review;
  const single = blockers.length === 1;
  const worker = (id: string) => id !== "" && id !== threadId;
  const first = blockers[0];
  const target = single && first && worker(first.threadId) ? first.threadId : "";
  return (
    <>
      <div className={body}>
        <Header heading="Ember is still working" icon={<Flame state="working" size="setting" still={reduced} />}>
          {blockers.some((item) => item.threadId)
            ? `Finish or stop ${single ? "this task" : "these tasks"} before resetting Ember.`
            : "Wait for this work to finish before resetting Ember."}
        </Header>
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
                    View task <ArrowRight aria-hidden />
                  </Button>
                </DialogClose>
              )}
            </li>
          ))}
        </ul>
        <p className="text-body-sm text-cf-text-secondary">Nothing has been deleted. Reset won’t stop your workers or run automatically when work finishes.</p>
      </div>
      <Actions>
        {(target || (enabled && threadId)) && (
          <DialogClose asChild>
            <Button type="button" size="sm" data-testid="ember-reset-view-task" autoFocus onClick={() => {
              closeSettings();
              if (target) openThread(target);
              else { openEmber(threadId); openEmberBoard(); }
            }}>
              {target ? "View task" : "View board"} <ArrowRight aria-hidden className="size-3.5" />
            </Button>
          </DialogClose>
        )}
      </Actions>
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
    <div className="px-5 py-8 text-center" role="status">
      <Flame state="idle" size="setting" still asleep={asleep} className="mb-3" />
      <DialogTitle>Resetting Ember…</DialogTitle>
      <DialogDescription className="mt-1">Clearing private data and canceling follow-ups.</DialogDescription>
    </div>
  );
}

function Complete({ result, reduced }: { result: EmberResetResult; reduced: boolean }) {
  const { enabled, archived, threadId } = result;
  return (
    <>
      <div className={body} role="status">
        <Header heading="Ember has been reset" complete
          icon={<Flame state="idle" size="setting" still={reduced} asleep={!enabled} className={enabled && !reduced ? "cf-ember-peek" : undefined} />}>
          {enabled ? "Ember will start fresh." : "Ember is still off. It will start fresh when you turn it on."}{" "}
          {archived && "Your previous chat is archived. "}No follow-ups are scheduled.
        </Header>
      </div>
      <Actions done>
        {enabled && threadId && (
          <DialogClose asChild>
            <Button type="button" size="sm" autoFocus data-testid="ember-reset-open" onClick={() => { closeSettings(); openEmber(threadId); }}>
              Open Ember <ArrowRight aria-hidden className="size-3.5" />
            </Button>
          </DialogClose>
        )}
      </Actions>
    </>
  );
}

export function EmberResetSection({ section }: { section: SettingSectionView }) {
  const [state, setState] = useState<ResetState | null>(null);
  const reduced = typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  async function reviewReset() {
    // Cancel and reopen can race an earlier review. Only the current request can show its snapshot.
    const request = { step: "loading" } as const;
    setState(request);
    try {
      const review = await reviewEmberReset();
      setState((current) => current === request ? { step: review.blockers.length ? "blocked" : "confirm", review } : current);
    } catch (err) {
      setState((current) => current === request ? { step: "error", title: "Couldn’t review reset", message: errorMessage(err) } : current);
    }
  }

  async function reset(review: EmberResetReview, confirmation: string) {
    setState({ step: "resetting", enabled: review.enabled });
    try {
      // Run immediately. A quick success lets the nod finish, a slow one waits for the daemon.
      const [result] = await Promise.all([
        resetEmber(review, confirmation),
        review.enabled && !reduced ? new Promise<void>((resolve) => setTimeout(resolve, 1080)) : undefined,
      ]);
      setState({ step: "complete", result });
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
          <p className="mt-1.5 text-caption-sm">Your chats and files stay. This can’t be undone.</p>
        </div>
        <Dialog open={state !== null} onOpenChange={(open) => {
          if (open) void reviewReset();
          else if (state?.step !== "resetting") setState(null);
        }}>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" size="sm" data-testid="ember-reset-review"
              className="border-cf-error/45 bg-cf-surface-overlay text-cf-error-text hover:border-cf-error hover:bg-cf-error-surface hover:text-cf-error-text dark:border-cf-error/45 dark:bg-cf-surface-overlay dark:hover:bg-cf-error-surface">
              Review reset…
            </Button>
          </DialogTrigger>
          {state && (
            <DialogContent
              className="top-1/2 flex max-h-[calc(100dvh-2rem)] w-[456px] -translate-y-1/2 flex-col overflow-hidden border-cf-border-strong motion-reduce:animate-none!"
              overlayClassName="motion-reduce:animate-none!"
              data-testid="ember-reset-dialog"
              data-step={state.step}
              onCloseAutoFocus={(event) => {
                // A task or the fresh chat takes focus when leaving Settings.
                if (!useViewsStore.getState().settingsOpen) event.preventDefault();
              }}
            >
              {state.step === "loading" && (
                <>
                  <div className={body} role="status">
                    <DialogTitle>Reviewing reset…</DialogTitle>
                    <DialogDescription className="mt-1">Checking Ember’s private data and active work.</DialogDescription>
                  </div>
                  <Actions />
                </>
              )}
              {state.step === "blocked" && <Blocked review={state.review} reduced={reduced} />}
              {state.step === "confirm" && <Confirmation review={state.review} onReset={(typed) => { void reset(state.review, typed); }} />}
              {state.step === "resetting" && <Resetting animate={state.enabled && !reduced} />}
              {state.step === "complete" && <Complete result={state.result} reduced={reduced} />}
              {state.step === "error" && (
                <>
                  <div className={body} role="alert">
                    <Header heading={state.title}>{state.message}</Header>
                  </div>
                  <Actions>
                    <Button type="button" size="sm" autoFocus data-testid="ember-reset-retry" onClick={() => { void reviewReset(); }}>
                      Review again
                    </Button>
                  </Actions>
                </>
              )}
            </DialogContent>
          )}
        </Dialog>
      </div>
    </section>
  );
}

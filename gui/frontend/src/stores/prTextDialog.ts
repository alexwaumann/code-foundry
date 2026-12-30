/**
 * The app's dialogs that send a text about a pull request: the review dialog (stores/reviewDialog.ts)
 * and the comment dialog (stores/commentDialog.ts), each one per window, for one pull request at a
 * time, and each pull request's unsent text (and a review's verdict). The palette's row opens one
 * for the pull request in front of the user (present), and a caller's ask for the one it names
 * (stores/views.ts); it runs its command itself, as the question that command would ask (`asked`),
 * and shows a refusal in place. The run that a caller's ask waits for carries its dialog and window
 * (askedArgs), so that the daemon answers the caller with its result. Closed, the dialog answers
 * that caller: with the refusal it showed (refused), else declined; closed while its text is sent,
 * the send's end answers it. Registered with registerOwnDialog, so that a page's guarded question
 * waits for it.
 *
 * The draft outlives the dialog: Cancel, Escape, Open diff, Pick another and a refusal keep the
 * text for the next open; only a posted one clears it, and only while the draft is still what was
 * sent. A refusal stays until the next try or until the pull request changes (reviewFacts). Closed
 * while its text is sent, the dialog lets it run, and a refusal that nothing shows then is toasted.
 * A send belongs to its pull request, not to one opening: the dialog opened again for it meanwhile
 * shows it sending, sends no second one, and takes its outcome; a later caller's ask there hears
 * that an earlier try sent it (unavailable), since the user closed nothing.
 */
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { notify } from "@/lib/notify";
import { prRefOf, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { answerAsked, askedArgs, couldNotShow, onAskedClose, openAsked, type AskedDialog } from "./askedDialog";
import { runCommandForResult } from "./commands";
import { registerOwnDialog } from "./confirm";
import { getUiContext } from "./context";
import { pullRequestDetail, pullRequestKey } from "./gh";

/** An unsent text, and what else the dialog asks with it (a review's verdict). */
export interface PrTextDraft {
  text: string;
}

export interface PrTextDialogOpen {
  pr: PrRef;
  /**
   * The head commit the user was shown, which a review is of; "" for none, when the dialog's first
   * read gives it. One that is not the pull request's head now is said at once.
   */
  head: string;
  /** Each opening's own: a dialog for the same pull request opened again starts afresh. */
  seq: number;
  /** The caller's ask that waits for this opening; null for none, and once it is answered. */
  asked: AskedDialog | null;
  /** The palette opened it: it has Pick another (stores/prPick.ts). Never for a caller's ask. */
  repick: boolean;
}

export interface PrTextDialogState<D extends PrTextDraft> {
  /** The last opening; kept while it closes, so that it is drawn until it is gone. */
  open: PrTextDialogOpen | null;
  /** It shows. */
  shown: boolean;
  /** The draft being sent for each pull request (pullRequestKey), and the opening that sent it. */
  running: Readonly<Record<string, { sent: D; seq: number }>>;
  /** The last refusal, and the facts of the pull request it was about (reviewFacts). */
  refusal: { message: string; facts: string } | null;
  /** Unsent drafts by pullRequestKey. */
  drafts: Readonly<Record<string, D>>;
}

/** What a caller of the dialog gives it (all optional). */
export interface PrTextAsk<D extends PrTextDraft> {
  /** The commit the caller was shown; else the detail's, or the one it reads first. */
  head?: string;
  /** The caller's text and the rest, which fill only a draft the user has not written. */
  fill?: Partial<D>;
  /** The caller's ask that waits for the dialog. */
  asked?: AskedDialog | null;
  /** The palette opens it: it has Pick another. */
  repick?: boolean;
}

/** What one of the dialogs is: its command, and what it sends and says. */
export interface PrTextDialogSpec<D extends PrTextDraft> {
  command: string;
  empty: D;
  /** The draft that an opening starts on, from the one kept (`was`) and what the caller gives. Text the user wrote wins. */
  fill: (was: D, caller: Partial<D>) => D;
  /** What a caller's ask gives the dialog, from its params. */
  fromParams: (params: Readonly<Record<string, string>> | undefined) => Partial<D>;
  /** The command's arguments besides the pull request and the text. */
  args: (sent: D, head: string) => Record<string, string>;
  /** The toast of a send whose result says nothing. */
  done: (n: number) => string;
  /** The toast's title of a refusal that no dialog shows any more. */
  failed: (n: number) => string;
  /** Why a later caller's ask did nothing: an earlier try sent it. */
  overtaken: (n: number) => string;
}

export interface PrTextDialog<D extends PrTextDraft> {
  useStore: UseBoundStore<StoreApi<PrTextDialogState<D>>>;
  /** ref's unsent draft; an empty one when it has none. */
  draft: (s: Pick<PrTextDialogState<D>, "drafts">, ref: PrRef) => D;
  /** The draft being sent for ref, or null. */
  running: (s: Pick<PrTextDialogState<D>, "running">, ref: PrRef) => D | null;
  /** Opens the dialog for pr, with what the caller gives. An opening that it replaces answers its caller. */
  open: (pr: PrRef, opts?: PrTextAsk<D>) => void;
  /** Closes the dialog; the draft stays, and a text it sent runs on. A caller's ask hears the refusal shown (`refused`), else declined. */
  close: (refused?: string | null) => void;
  setDraft: (ref: PrRef, draft: Partial<D>) => void;
  /**
   * The dialog's confirm: its command with `sent`, of `head`. The dialog asked, so the daemon does
   * not ask again. On success it closes, the draft goes and the daemon's message is toasted; a
   * refusal stays in the dialog, about the pull request as it was (`facts`). A second press while
   * one runs for that pull request sends nothing, also from the dialog opened again for it. A
   * caller's ask hears the result from the daemon; a refusal that its opening no longer shows is
   * told to it here (refused).
   */
  confirm: (sent: D, head: string, facts: string) => Promise<void>;
  /**
   * The palette's row: the dialog for the pull request in front of the user (the focused tab's, or
   * the thread's one open pull request: stores/context.ts), which the row names, with Pick another.
   * false with none, so that the palette asks for the arguments.
   */
  present: () => boolean;
  /** The command with ask (its ShowView): the dialog for the pull request that the call names, with what it gave filled in. */
  presentAsked: (params: Readonly<Record<string, string>> | undefined) => void;
}

/** One of the dialogs, by its spec. */
export function createPrTextDialog<D extends PrTextDraft>(spec: PrTextDialogSpec<D>): PrTextDialog<D> {
  const useStore = create<PrTextDialogState<D>>()(() => ({ open: null, shown: false, running: {}, refusal: null, drafts: {} }));
  registerOwnDialog(useStore, (s) => s.shown);
  let seq = 0;

  const draft = (s: Pick<PrTextDialogState<D>, "drafts">, ref: PrRef): D => s.drafts[pullRequestKey(ref.slug, ref.number)] ?? spec.empty;

  /** Answers the ask of the opening there, which the user leaves: with the refusal that it showed, else declined. One being sent is answered by its end (confirm). */
  function settleAsk(refused: string | null): void {
    const s = useStore.getState();
    const open = s.open;
    if (!open?.asked || s.running[pullRequestKey(open.pr.slug, open.pr.number)]?.seq === open.seq) return;
    answerAsked(open.asked, refused === null ? "declined" : "refused", refused ?? undefined);
    useStore.setState({ open: { ...open, asked: null } });
  }

  /** Answers the ask of the opening there, whose work an earlier try did: why, as unavailable (couldNotShow). */
  function overtaken(why: string): void {
    const open = useStore.getState().open;
    if (!open?.asked) return;
    couldNotShow(open.asked, why);
    useStore.setState({ open: { ...open, asked: null } });
  }

  /** Whether the dialog shows the pull request `key` now. */
  const showing = (s: PrTextDialogState<D>, key: string) => s.shown && s.open !== null && pullRequestKey(s.open.pr.slug, s.open.pr.number) === key;

  function setRunning(key: string, what: { sent: D; seq: number } | null): void {
    useStore.setState((s) => {
      const { [key]: _was, ...rest } = s.running;
      return { running: what === null ? rest : { ...rest, [key]: what } };
    });
  }

  /** Forgets ref's draft, its text posted, unless the user wrote on since `sent`; whether it did. */
  function clearDraft(ref: PrRef, sent: string): boolean {
    const key = pullRequestKey(ref.slug, ref.number);
    const s = useStore.getState();
    if ((s.drafts[key]?.text ?? "") !== sent) return false;
    const { [key]: _gone, ...rest } = s.drafts;
    useStore.setState({ drafts: rest });
    return true;
  }

  function open(pr: PrRef, opts: PrTextAsk<D> = {}): void {
    settleAsk(null);
    seq += 1;
    const key = pullRequestKey(pr.slug, pr.number);
    const head = opts.head ?? pullRequestDetail(key)?.pullRequest.headSha ?? "";
    const asked = opts.asked ?? null;
    useStore.setState((s) => ({
      open: { pr, head, seq, asked, repick: asked === null && opts.repick === true },
      shown: true,
      refusal: null,
      drafts: { ...s.drafts, [key]: spec.fill(s.drafts[key] ?? spec.empty, opts.fill ?? {}) },
    }));
    // The caller went before the user answered: the dialog closes, the draft stays, and nobody hears it.
    onAskedClose(asked, () => {
      const s = useStore.getState();
      if (s.open?.asked === asked) useStore.setState({ open: { ...s.open, asked: null }, shown: false, refusal: null });
    });
  }

  function close(refused: string | null = null): void {
    if (!useStore.getState().shown) return;
    settleAsk(refused);
    useStore.setState({ shown: false, refusal: null });
  }

  async function confirm(sent: D, head: string, facts: string): Promise<void> {
    const s = useStore.getState();
    const opened = s.open;
    if (!opened || !s.shown) return;
    const key = pullRequestKey(opened.pr.slug, opened.pr.number);
    if (s.running[key]) return;
    setRunning(key, { sent, seq: opened.seq });
    useStore.setState({ refusal: null });
    const { asked } = opened;
    const n = opened.pr.number;
    const failed: { message: string | null } = { message: null };
    const args: Record<string, string> = { repo: opened.pr.slug, number: String(n), ...spec.args(sent, head), ...askedArgs(asked) };
    if (sent.text.trim() !== "") args.body = sent.text;
    const res = await runCommandForResult(spec.command, args, {
      quiet: true,
      asked: true,
      onError: (message) => {
        failed.message = message;
      },
      expected: () => true,
    });
    setRunning(key, null);
    const now = useStore.getState();
    // The opening that sent it is still the one there, shown or closed meanwhile.
    const mine = now.open?.seq === opened.seq;
    // The dialog that shows this pull request now, the one that sent it or opened again for it,
    // takes the outcome; another pull request's is left alone.
    const here = showing(now, key);
    if (res) {
      const cleared = clearDraft(opened.pr, sent.text);
      notify({ level: "success", title: res.message || spec.done(n) });
      // The daemon answered the caller with this run.
      if (mine && now.open && asked) useStore.setState({ open: { ...now.open, asked: null } });
      // Opened again and written on while it was sent, the dialog stays with what is new. Opened
      // again for a later caller and not written on, the user closed nothing: it hears that an
      // earlier try sent it (unavailable), not a no.
      if (here && cleared && !mine) overtaken(spec.overtaken(n));
      if (here && cleared) close();
      return;
    }
    // Still in place for the caller to wait on, or told to it now that nothing shows it.
    if (asked && !(here && mine)) {
      answerAsked(asked, failed.message === null ? "declined" : "refused", failed.message ?? undefined);
      const after = useStore.getState().open;
      if (mine && after) useStore.setState({ open: { ...after, asked: null } });
    }
    if (here) {
      useStore.setState({ refusal: failed.message === null ? null : { message: failed.message, facts } });
      return;
    }
    if (failed.message !== null) notify({ level: "error", title: spec.failed(n), description: failed.message });
  }

  return {
    useStore,
    draft,
    running: (s, ref) => s.running[pullRequestKey(ref.slug, ref.number)]?.sent ?? null,
    open,
    close,
    setDraft: (ref, partial) => {
      const key = pullRequestKey(ref.slug, ref.number);
      useStore.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...spec.empty, ...s.drafts[key], ...partial } } }));
    },
    confirm,
    present: () => {
      const pr = prRefOf(getUiContext().activePullRequest ?? "");
      if (pr === null) return false;
      open(pr, { repick: true });
      return true;
    },
    presentAsked: (params) => {
      const pr = prRefOfTab({ params: { slug: params?.repo ?? "", number: params?.number ?? "" } });
      openAsked(params, () => useStore.getState().shown, (asked) => {
        if (pr === null) return "the call named no pull request";
        open(pr, { ...(params?.head && { head: params.head }), fill: spec.fromParams(params), asked });
        return null;
      });
    },
  };
}

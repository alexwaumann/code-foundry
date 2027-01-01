/**
 * What outlives an opening of the app's dialogs that send a text about a pull request: the review
 * dialog (stores/reviewDialog.ts) and the comment dialog (stores/commentDialog.ts), which a call
 * opens (components/pr/openPrTextDialogs.ts). Each pull request's unsent text (and a review's
 * verdict), and the send, a run of its pull request (stores/prDialogRuns.ts says how it goes).
 *
 * The draft outlives the dialog: Cancel, Escape and a refusal keep the text for the next open; only
 * a posted one clears it, and only while the draft is still what was sent. An opening starts on
 * the draft kept, with what its caller gives filling only text the user has not written (fill).
 */
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { notify } from "@/lib/notify";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { pullRequestKey } from "./gh";
import { createPrDialogRuns, type PrDialogOpening, type PrDialogRuns } from "./prDialogRuns";

/** An unsent text, and what else the dialog asks with it (a review's verdict). */
export interface PrTextDraft {
  text: string;
}

export interface PrTextDraftsState<D extends PrTextDraft> {
  /** Unsent drafts by pullRequestKey. */
  drafts: Readonly<Record<string, D>>;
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
  useDrafts: UseBoundStore<StoreApi<PrTextDraftsState<D>>>;
  /** The sends, one per pull request at a time; what runs is the draft sent. */
  runs: PrDialogRuns<D>;
  /** ref's unsent draft; an empty one when it has none. */
  draft: (s: PrTextDraftsState<D>, ref: PrRef) => D;
  setDraft: (ref: PrRef, draft: Partial<D>) => void;
  /** An opening for ref starts: its draft is the one kept, with what the caller gives where the user wrote nothing. */
  fill: (ref: PrRef, caller: Partial<D>) => void;
  fromParams: PrTextDialogSpec<D>["fromParams"];
  /**
   * The dialog's confirm: its command with `sent`, of `head`, as a run of its pull request. On
   * success the draft goes, unless the user wrote on since, and the daemon's message is toasted;
   * the dialog that shows the pull request closes with it, unless the user wrote on there.
   */
  confirm: (from: PrDialogOpening, sent: D, head: string, facts: string) => Promise<void>;
}

/** One of the dialogs, by its spec. */
export function createPrTextDialog<D extends PrTextDraft>(spec: PrTextDialogSpec<D>): PrTextDialog<D> {
  const useDrafts = create<PrTextDraftsState<D>>()(() => ({ drafts: {} }));
  const runs = createPrDialogRuns<D>();

  /** Forgets ref's draft, its text posted, unless the user wrote on since `sent`; whether it did. */
  function clearDraft(ref: PrRef, sent: string): boolean {
    const key = pullRequestKey(ref.slug, ref.number);
    const s = useDrafts.getState();
    if ((s.drafts[key]?.text ?? "") !== sent) return false;
    const { [key]: _gone, ...rest } = s.drafts;
    useDrafts.setState({ drafts: rest });
    return true;
  }

  return {
    useDrafts,
    runs,
    draft: (s, ref) => s.drafts[pullRequestKey(ref.slug, ref.number)] ?? spec.empty,
    setDraft: (ref, partial) => {
      const key = pullRequestKey(ref.slug, ref.number);
      useDrafts.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...spec.empty, ...s.drafts[key], ...partial } } }));
    },
    fill: (ref, caller) => {
      const key = pullRequestKey(ref.slug, ref.number);
      useDrafts.setState((s) => ({ drafts: { ...s.drafts, [key]: spec.fill(s.drafts[key] ?? spec.empty, caller) } }));
    },
    fromParams: spec.fromParams,
    confirm: (from, sent, head, facts) => {
      const n = from.pr.number;
      const args: Record<string, string> = { repo: from.pr.slug, number: String(n), ...spec.args(sent, head) };
      if (sent.text.trim() !== "") args.body = sent.text;
      return runs.run(from, {
        what: sent,
        command: spec.command,
        args,
        facts,
        succeeded: (res) => {
          const cleared = clearDraft(from.pr, sent.text);
          notify({ level: "success", title: res.message || spec.done(n) });
          // Written on while it was sent, the dialog stays with what is new.
          return cleared;
        },
        overtaken: spec.overtaken(n),
        failed: spec.failed(n),
      });
    },
  };
}

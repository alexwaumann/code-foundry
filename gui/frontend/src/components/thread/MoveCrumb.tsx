import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { focusDropped, focusMovedThreadPrompt, holdMovePicker } from "@/stores/movePicker";
import { openMovePickerNow, useMovePickerShows } from "./openMovePicker";

/**
 * The header crumb's place for a No project thread as the move picker's trigger (./MovePicker.tsx):
 * a chevron after "No project", drawn pressed while the picker shows.
 */
export function MoveCrumb({ threadId, children }: { threadId: string; children: ReactNode }) {
  const open = useMovePickerShows(threadId);
  // Leaving the thread (its header unmounts) closes the picker, so coming back does not find it
  // open. A header that mounts again at once (its tab drawn as it opens, React's effect replay)
  // is not leaving: the picker a menu asked for while the thread's tab opened stays open.
  // The thread moving (from here or the CLI) unmounts the crumb: when the keyboard was on it, it
  // falls to the body, so the thread's prompt takes it. Only then: a header remounting while the
  // keyboard is nowhere of its own (the menu that asked for the picker just went) must not leave a
  // request the prompt serves once the picker has the keyboard, which would close it.
  const hadKeyboard = useRef(false);
  useEffect(() => {
    const done = holdMovePicker(threadId);
    return () => {
      done();
      if (hadKeyboard.current && focusDropped()) focusMovedThreadPrompt(threadId);
    };
  }, [threadId]);
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1 outline-none [--wails-draggable:no-drag] hover:bg-cf-control-hover hover:text-cf-text focus-visible:ring-1 focus-visible:ring-cf-focus aria-expanded:bg-cf-control-hover aria-expanded:text-cf-text"
      data-testid="thread-crumb-move"
      onClick={() => {
        openMovePickerNow(threadId);
      }}
      onFocus={() => {
        hadKeyboard.current = true;
      }}
      onBlur={() => {
        hadKeyboard.current = false;
      }}
    >
      {children}
      <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden />
    </button>
  );
}

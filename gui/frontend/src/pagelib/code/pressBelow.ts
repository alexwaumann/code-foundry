import { editorHandle, type FileEditor } from "@/lib/codeEditor";

/** What a press on these is for is their own. */
const OWN_PRESS = "a, button, input, select, textarea, [role=button], [contenteditable=true]";

/**
 * In the editor in `box`, a press below the last line puts the caret at the end of the text, as a
 * browser's own text field does. There the editor draws nothing, and in the app's window WebKit
 * left the caret where it was, so the click seemed to do nothing. `row` gives what a line, counted
 * from 1, is drawn in: below a last line that is not drawn there is no room. Returns the stop.
 */
export function endOnPressBelow(box: HTMLElement, editor: () => Pick<FileEditor, "getText" | "focus" | "getViewState" | "setSelections"> | null, row: (line: number) => HTMLElement | null): () => void {
  const down = (e: MouseEvent) => {
    const now = editor();
    if (!now || e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.composedPath()[0];
    if (target instanceof Element && target.closest(OWN_PRESS)) return;
    const lines = now.getText().split("\n");
    const last = row(lines.length);
    if (!last || e.clientY <= last.getBoundingClientRect().bottom) return;
    // Before WebKit moves the focus or the selection.
    e.preventDefault();
    editorHandle(now).focus({ line: lines.length - 1, character: lines.at(-1)?.length ?? 0 });
  };
  box.addEventListener("mousedown", down);
  return () => { box.removeEventListener("mousedown", down); };
}

/**
 * Copies text to the clipboard and resolves to whether it did. WebKit allows it only for a few
 * seconds after a click or a key press in the page, so have the text ready, or nearly. It
 * leaves the focus and what is selected alone.
 */
export async function copyText(text: string): Promise<boolean> {
  // Typed as always there, but a document that is no secure context has none.
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (!clipboard) return copyByCommand(text);
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The copy command, with its event filled in. */
function copyByCommand(text: string): boolean {
  let copied = false;
  // Cancelled, WebKit runs the command with nothing selected too.
  const allow = (e: Event) => { e.preventDefault(); };
  const fill = (e: ClipboardEvent) => {
    e.clipboardData?.setData("text/plain", text);
    e.preventDefault();
    e.stopImmediatePropagation();
    copied = e.clipboardData !== null;
  };
  document.addEventListener("beforecopy", allow, true);
  document.addEventListener("copy", fill, true);
  try {
    // Deprecated, and the only copy without the clipboard.
    // oxlint-disable-next-line typescript/no-deprecated
    return document.execCommand("copy") && copied;
  } finally {
    document.removeEventListener("beforecopy", allow, true);
    document.removeEventListener("copy", fill, true);
  }
}

/** Whether a phrase starting `text` takes a space after `before`, as joinPhrases in gui/paste.go decides for a paste. */
function spaceBefore(text: string, before: string): boolean {
  if (before === "" || /\s$/.test(before) || text.startsWith("\n")) return false;
  // An odd count of straight quotes means one is open: it hugs the words inside it.
  if ((before.endsWith('"') || text.startsWith('"')) && before.split('"').length % 2 === 0) return false;
  return !/[([{“‘«]$/.test(before) && !/^[,.;:!?…)\]}”’»]/.test(text);
}

/**
 * A phrase as inserted at a caret with `before` and `after` around it (the paragraph's
 * text on either side): trimmed of spaces, a space in front unless spaceBefore says not, and
 * one after only when a word follows straight on. A line break in it is a spoken command's,
 * so it stays, even alone. Its capitalisation is the engine's. "" for a blank phrase.
 */
export function phraseAtCaret(text: string, before: string, after = ""): string {
  const t = text.replace(/^[^\S\n]+|[^\S\n]+$/g, "");
  if (t === "") return "";
  const lead = spaceBefore(t, before) ? " " : "";
  const trail = !t.endsWith("\n") && /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  return `${lead}${t}${trail}`;
}

import { injected } from "./bridge";

/**
 * Copies text to the clipboard and resolves to whether it did. WebKit allows it only for a few
 * seconds after a click or a key press in the page, so have the text ready, or nearly. It
 * leaves the focus and what is selected alone. A page without a build step has it as
 * `cf.copyText`.
 */
export async function copyText(text: string): Promise<boolean> {
  return await injected().sdk.copyText(text);
}

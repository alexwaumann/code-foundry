/**
 * A page that was written for an earlier version of what the app gives pages: an HTML page that
 * loads /cf/bridge.js, where one written now loads /cf/v1/bridge.js, and a self-contained one
 * that starts with <!-- cf:artifact -->, where one written now has <!-- cf:artifact v1 -->. Its
 * calls cannot show it: a value or a result that changed looks like any other.
 *
 * Such a page is shown as it is. Once it asks the app for anything, the app says beside it that
 * the page needs an update (components/files/PageUpdate.tsx). What it reads goes through. An
 * action or a command that changes something may mean something else by now, so it is refused
 * until the user says that the page works (page.update.dismiss). Pure.
 */
import { failed } from "@/api/pageFailure";

export const NEEDS_UPDATE = failed("unavailable", "this page was written for an earlier Code Foundry, so it changes nothing until it is updated, or until the user dismisses the notice above it");

/** The script's address, or the first line, that says what a page is written for. */
export interface PageContract { was: string; now: string }

export const FRAMED: PageContract = { was: 'load "/cf/bridge.js"', now: 'load "/cf/v1/bridge.js"' };
export const SELF_CONTAINED: PageContract = { was: 'start with "<!-- cf:artifact -->"', now: 'start with "<!-- cf:artifact v1 -->"' };

/** The composer text "Ask Claude" puts in the thread. */
export function askToUpdatePage(page: string, { was, now }: PageContract): string {
  return `Please update the page ${page} for this version of Code Foundry. It was written for an earlier one, so some of its calls may no longer fit. ` +
    `Use the code-foundry-pages skill (reference/earlier-pages.md): check each call, then have the page ${now} and no longer ${was}, and run code-foundry page check on it.`;
}

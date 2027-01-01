// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FRONTEND } from "./scan";

/**
 * The dialog foundation's rules that a source can show. Every dialog, the app's and a page's, gets
 * its backdrop, place, width, bounds and close path from one place (lib/dialogPolicy.ts,
 * lib/dialogFrame.ts), so that a dialog cannot drift from the others and a change to all of them is
 * made once. A dialog is framed unless it says otherwise, and the few that do stand in UNFRAMED with
 * the reason. A yes or a no is a question (ask), a dialog that a call opens goes through openDialog,
 * and the few that hold their own open state stand in OWN_DIALOGS with the reason.
 */

const sources = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/**/*.d.ts"], { query: "?raw", import: "default", eager: true });

/** The foundation: what it is made of, and all that draws a dialog. */
const FOUNDATION = [
  "src/lib/dialogPolicy.ts",
  "src/lib/dialogResult.ts",
  "src/lib/dialogFrame.ts",
  "src/lib/DialogX.tsx",
  "src/lib/dialogDefinition.ts",
  "src/lib/openDialog.ts",
  "src/lib/DialogOutlet.tsx",
  "src/components/ui/dialog.tsx",
  "src/components/ui/dialog-frame.tsx",
  "src/components/ui/page-dialog.tsx",
  "src/components/ui/dialog-layer.tsx",
  "src/pagelib/dialog.tsx",
  "src/pagelib/openDialog.ts",
];

/** The two hosts, which take backdrop, place, width and bounds from the policy. */
const HOSTS = ["src/components/ui/dialog.tsx", "src/pagelib/dialog.tsx"];

/**
 * What the foundation may import: React and Radix, other parts of lib and components/ui, and the
 * shell's keyboard return, which the app's host hands the keyboard back through, with its menus' half
 * (menuReturn), which a page's host goes back through. No feature: a dialog of a feature is built on
 * the foundation, never the other way.
 */
const FOUNDATION_MAY_IMPORT = [/^react(-dom(\/client)?)?$/, /^radix-ui$/, /^lucide-react$/, /^@\/lib\//, /^@\/components\/ui\//, /^@\/shell\/(keyboardReturn|menuReturn)$/];

/**
 * The dialogs that are not in the frame (`frame={false}` or `size="sheet"` on DialogContent), each
 * with why. Any other dialog is framed: a title, a body, a notice and a button row, the policy's
 * widths and bounds.
 */
const UNFRAMED: Record<string, string> = {
  "src/components/settings/SettingsSheet.tsx": "a sheet: Settings and Themes, pages with their own header and scrolling regions",
  "src/components/usage/UsageSheet.tsx": "a sheet: the Usage page, with its own header and scrolling regions",
  "src/ember/components/EmberReview.tsx": "a sheet: Ember's review, a page of its own",
  "src/components/needs/NeedsPopup.tsx": "a sheet of the threads that need the user, framed only while it shows one's request",
  "src/components/update/UpdateDialog.tsx": "the updater: its notes scroll in a region of their own between a header and a footer",
  "src/components/compose/AttachmentLightbox.tsx": "the picture viewer: the picture itself, on a darker scrim",
  "src/components/palette/CommandPalette.tsx": "the palette: a search field and a list, with no title or button row",
  "src/components/help/HelpOverlay.tsx": "Help: a page of keys, laid out in its own columns",
  "src/ember/components/EmberMemory.tsx": "one of Ember's side panels, along the window's right edge",
  "src/ember/components/EmberRequests.tsx": "one of Ember's side panels, along the window's right edge",
};

/**
 * The dialogs outside the foundation that mount a Dialog of their own, open while their own state
 * says so, each with why: those in UNFRAMED too. Any other is a question (ask, requestConfirm in
 * stores/confirm.ts) or defined with defineDialog and opened with openDialog (lib/openDialog.ts),
 * which gives its caller a result and counts it as one of the app's dialogs, that a page's question
 * waits for.
 */
const OWN_DIALOGS: Record<string, string> = {
  "src/components/confirm/ConfirmDialog.tsx": "the renderer of ask: every question, the app's, a command's, a page's and a plugin's, is drawn here",
  "src/components/themes/editor/SaveThemeDialog.tsx": "the theme editor's Save…: the editor's store holds it open with the draft and its saving, and the editor's Escape reads that",
  "src/ember/settings/EmberResetSection.tsx": "Ember's reset: one dialog that steps from the review to a typed confirmation, the reset and a retry, and that does not close while it resets",
};

/** Where registerOwnDialog (stores/confirm.ts) is called: openDialog's outlet and plugins' page dialogs. */
const REGISTER_OWN_DIALOG = ["src/stores/confirm.ts", "src/components/dialog/AppDialogOutlet.tsx", "src/stores/pageDialogs.ts"];

/**
 * The runs that hold a caller's ask by hand (AskedAnswer.hold or done), each with why. Any other run
 * that answers a dialog's caller goes through runAsked (stores/askedOpenDialog.ts). The worktree
 * dialogs close before their run starts, so nothing holds their caller.
 */
const HELD_BY_HAND: Record<string, string> = {
  "src/stores/requestReviewDialog.ts": "Request a Review asks each reviewer in turn, a loop of runs whose end answers the caller with those asked",
};

/** A call that holds or answers a caller's ask by hand. */
const holdsByHand = (source: string) => /\b(asked|answer)\??\.(hold|done)\(/.test(source);

/** A Dialog root mounted in JSX, not one of its parts. */
const mountsDialog = (source: string) => /<Dialog(?=[\s>])/.test(source);

/** Each `<DialogContent …>` opening tag in a source, with the line it starts on. */
function contentTags(source: string): { line: number; tag: string }[] {
  const tags: { line: number; tag: string }[] = [];
  for (let at = source.indexOf("<DialogContent"); at >= 0; at = source.indexOf("<DialogContent", at + 1)) {
    // Braces matched, so that a `>` in an expression does not end it.
    let depth = 0;
    let end = at;
    for (; end < source.length; end++) {
      const c = source[end];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    tags.push({ line: source.slice(0, at).split("\n").length, tag: source.slice(at, end + 1) });
  }
  return tags;
}

const unframedTag = (tag: string) => /\bframe=\{/.test(tag) || /\bsize="sheet"/.test(tag);

/** What breaks the foundation's rules, as messages that say what to write instead. */
function foundationProblems(files: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [file, source] of Object.entries(files)) {
    const foundation = FOUNDATION.includes(file);
    if (!foundation && (/import\s*\{[^}]*\bDialog\b[^}]*\}\s*from\s*"radix-ui"/.test(source) || source.includes("@radix-ui/react-dialog")))
      problems.push(`${FRONTEND}${file}  Radix's Dialog outside the foundation. Use Dialog and DialogContent from components/ui/dialog.tsx: its backdrop, place, width and close path are every dialog's.`);
    if (foundation)
      for (const [, from] of source.matchAll(/from\s+"([^"]+)"/g))
        if (from && !FOUNDATION_MAY_IMPORT.some((ok) => ok.test(from)))
          problems.push(`${FRONTEND}${file}  imports ${from}. The dialog foundation imports no feature: move what it needs into lib, or let the feature pass it in.`);
    if (foundation) continue;
    if (mountsDialog(source) && !(file in UNFRAMED) && !(file in OWN_DIALOGS))
      problems.push(`${FRONTEND}${file}  mounts a Dialog of its own. A yes or a no is a question: ask or requestConfirm (stores/confirm.ts). A dialog that a call opens is defined with defineDialog and opened with openDialog (lib/openDialog.ts), which gives the caller a result and holds a page's question while it shows. Only if its open state truly is its own, add it to OWN_DIALOGS in src/design/dialogFoundation.test.ts with the reason.`);
    if (source.includes("registerOwnDialog") && !REGISTER_OWN_DIALOG.includes(file))
      problems.push(`${FRONTEND}${file}  registers a dialog of its own with registerOwnDialog. A dialog that a call opens goes through openDialog (lib/openDialog.ts), whose outlet counts every one it shows as the app's: define it with defineDialog, and the caller gets its result rather than a store to watch.`);
    if (holdsByHand(source) && file !== "src/stores/askedOpenDialog.ts" && !(file in HELD_BY_HAND))
      problems.push(`${FRONTEND}${file}  holds a caller's ask by hand (AskedAnswer.hold or done). A dialog's run that answers its caller goes through runAsked (stores/askedOpenDialog.ts), usually with commandRun: it holds the ask while the run goes, answers with how the run ended also once the user closed the dialog, and toasts a refusal that no dialog shows any more. If the run truly cannot, add it to HELD_BY_HAND in src/design/dialogFoundation.test.ts with the reason.`);
    const tags = contentTags(source);
    const unframed = tags.filter((t) => unframedTag(t.tag));
    if (unframed.length > 0 && !(file in UNFRAMED))
      for (const t of unframed)
        problems.push(`${FRONTEND}${file}:${String(t.line)}  a DialogContent out of the frame. Leave frame and size out, so that it has the frame's title, body, button row, widths and bounds; if it truly cannot, add it to UNFRAMED in src/design/dialogFoundation.test.ts with the reason.`);
    for (const t of tags)
      if (!unframedTag(t.tag) && /className=[^>]*\b(max-h-|top-(1\/2|\[)|-translate-y-1\/2)/.test(t.tag))
        problems.push(`${FRONTEND}${file}:${String(t.line)}  a framed DialogContent with its own place or height. The policy bounds it by the window and places it: use position="center" on Dialog, or height on DialogContent.`);
  }
  for (const file of Object.keys(UNFRAMED))
    if (!(file in files) || !contentTags(files[file] ?? "").some((t) => unframedTag(t.tag)))
      problems.push(`${FRONTEND}${file}  stands in UNFRAMED but has no DialogContent out of the frame. Take it out of the list in src/design/dialogFoundation.test.ts.`);
  for (const file of Object.keys(OWN_DIALOGS))
    if (!mountsDialog(files[file] ?? ""))
      problems.push(`${FRONTEND}${file}  stands in OWN_DIALOGS but mounts no Dialog. Take it out of the list in src/design/dialogFoundation.test.ts.`);
  for (const file of Object.keys(HELD_BY_HAND))
    if (!holdsByHand(files[file] ?? ""))
      problems.push(`${FRONTEND}${file}  stands in HELD_BY_HAND but holds no caller's ask by hand. Take it out of the list in src/design/dialogFoundation.test.ts.`);
  for (const file of HOSTS) {
    const source = files[file] ?? "";
    if (!source.includes('from "@/lib/dialogPolicy"'))
      problems.push(`${FRONTEND}${file}  a dialog host that does not take from lib/dialogPolicy.ts. Its backdrop, places, widths and bounds are the policy's, the same in both hosts.`);
    if (/"[^"\n]*\b(bg-cf-scrim|top-\[14vh\]|max-h-\[calc|max-w-|(animate|fade|zoom)-(in|out))/.test(source))
      problems.push(`${FRONTEND}${file}  a backdrop, place, width, bound or animation of its own. Take DIALOG_BACKDROP, DIALOG_POSITIONS, dialogBox, DIALOG_BOUNDS and DIALOG_ANIMATION from lib/dialogPolicy.ts.`);
  }
  return problems;
}

const files = Object.fromEntries(Object.entries(sources).map(([path, src]) => [path.slice(1), src]));

describe("dialog foundation guard", () => {
  it("every dialog is built on the foundation, framed unless listed", () => {
    const problems = foundationProblems(files);
    expect(problems, `\n${problems.join("\n")}\n`).toEqual([]);
  });

  const host = (source: string) => ({ ...files, "src/components/ui/dialog.tsx": source });
  it.each<[string, Record<string, string>, RegExp]>([
    ["Radix's Dialog in a feature", { ...files, "src/x.tsx": `import { Dialog as D } from "radix-ui"` }, /Radix's Dialog outside/],
    ["a feature in the foundation", { ...files, "src/lib/dialogFrame.ts": `${files["src/lib/dialogFrame.ts"] ?? ""}\nimport { x } from "@/components/thread/x"` }, /imports @\/components\/thread\/x/],
    ["an unlisted unframed dialog", { ...files, "src/x.tsx": `<DialogContent frame={false} className="p-0">` }, /out of the frame/],
    ["a framed dialog placing itself", { ...files, "src/x.tsx": `<DialogContent className="top-1/2 -translate-y-1/2">` }, /its own place or height/],
    ["a framed dialog bounding itself", { ...files, "src/x.tsx": `<DialogContent width="md" className="max-h-[80vh]">` }, /its own place or height/],
    ["a listed dialog that is framed now", { ...files, "src/components/help/HelpOverlay.tsx": `<DialogContent>` }, /Take it out of the list/],
    ["a host with its own backdrop", host(`import { DIALOG_BOX } from "@/lib/dialogPolicy"\nconst c = "fixed inset-0 bg-cf-scrim"`), /animation of its own/],
    ["a host with its own animation", host(`import { DIALOG_BOX } from "@/lib/dialogPolicy"\nconst c = "data-[state=open]:zoom-in-95"`), /animation of its own/],
    ["a host with its own width", host(`import { DIALOG_BOX } from "@/lib/dialogPolicy"\nconst c = "max-w-lg"`), /animation of its own/],
    ["a yes or no in a Dialog of its own", { ...files, "src/x.tsx": `<Dialog open onOpenChange={setOpen}><DialogContent>…</DialogContent></Dialog>` }, /mounts a Dialog of its own/],
    ["a listed own dialog that mounts none now", { ...files, "src/ember/settings/EmberResetSection.tsx": `export const x = 1` }, /stands in OWN_DIALOGS but mounts no Dialog/],
    ["a dialog's run holding its caller by hand", { ...files, "src/x.tsx": `asked?.hold(true); await run(); asked?.hold(false); asked?.done();` }, /holds a caller's ask by hand/],
    ["a listed hand-held run that holds nothing now", { ...files, "src/stores/requestReviewDialog.ts": `export const x = 1` }, /stands in HELD_BY_HAND but holds no/],
    ["a store registering a dialog of its own", { ...files, "src/stores/x.ts": `registerOwnDialog(useXStore, (s) => s.open)` }, /registers a dialog of its own/],
  ])("finds %s", (_name, given, message) => {
    expect(foundationProblems(given).some((p) => message.test(p))).toBe(true);
  });
});

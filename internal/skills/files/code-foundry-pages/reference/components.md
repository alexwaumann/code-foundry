# @cf/ui: the app's components

{{cf.provenance}}

For the code-foundry-pages skill: every export of `@cf/ui` (`/cf/v1/ui.js`), the components the
app draws itself with (shadcn on Radix), and the props worth knowing. A name not on this
list does not exist: the import fails and the page shows the error. Each also takes
`className` (Tailwind classes, merged with `cn`) and its HTML element's or Radix part's props.
Icons come from `@cf/icons`: any Lucide name (`Archive`, `GitPullRequest`, `Check`; not `ArchiveIcon` or `LucideArchive`), sized
by `className="size-4"`; inside a Button they size themselves.

```tsx
import { Button, Dialog, DialogButton, DialogButtons, DialogContent } from "@cf/ui";
import { Archive } from "@cf/icons";
```

## Actions and text

- `Button`: `variant` default, secondary, outline, ghost, destructive or link; `size` default, xs, sm, lg, icon, icon-xs, icon-sm or icon-lg; `disabled`, `onClick`; `asChild` renders its child (an `<a>`) as the button.
- `buttonVariants`: the Button's classes as a function, `buttonVariants({ variant: "outline", size: "sm" })`, for a link that looks like a button.
- `Badge`: a small label; `variant` default, secondary, outline, destructive, or a status in the theme's tints: success, warning, error; `asChild`.
- `badgeVariants`: the Badge's classes as a function, like `buttonVariants`.
- `Kbd`: a key cap (`<Kbd>⌘K</Kbd>`); `variant` default or inherit (on a button: takes its colour); `size` default or sm.
- `KbdGroup`: a row of `Kbd`s.
- `Label`: a form label; `htmlFor`.
- `Separator`: a line; `orientation` horizontal or vertical.
- `Skeleton`: a pulsing placeholder block; size it with `className` (`h-4 w-32`).
- `Progress`: a bar; `value` 0 to 100, none for a sliding indeterminate bar.

## Layout

- `Card`: a raised, bordered box (flex column, gap and vertical padding built in); holds the parts below.
- `CardHeader`: title, description and an optional `CardAction` on the right.
- `CardTitle`: the card's heading.
- `CardDescription`: muted text under the title.
- `CardAction`: a button or menu at the header's right.
- `CardContent`: the body, padded on the sides.
- `CardFooter`: a row at the bottom.
- `Tabs`: `defaultValue` or `value` + `onValueChange`; holds a `TabsList` and a `TabsContent` per value.
- `SegmentedTabs`: compact panel navigation. Pass `label`, `items` (each has an `id` and `label`), `value` and `onChange`.
- `MetadataField`: a muted `label` and a primary value as children. Set `container-type: inline-size` on the parent for side columns at 680px.
- `TabsList`: the row of triggers.
- `TabsTrigger`: one tab; `value`.
- `TabsContent`: what a tab shows; `value`.
- `Collapsible`: show and hide a part; `open` + `onOpenChange` or `defaultOpen`.
- `CollapsibleTrigger`: what toggles it (`asChild` to use your own button).
- `CollapsibleContent`: what it shows and hides.

## Tables

- `Table`: a full-width table in a sideways-scrolling box.
- `TableHeader`: the `<thead>`.
- `TableBody`: the `<tbody>`.
- `TableFooter`: the `<tfoot>`, muted.
- `TableRow`: a row, highlighted on hover; `data-state="selected"` marks it.
- `TableHead`: a header cell.
- `TableCell`: a cell (no wrapping: add `whitespace-normal` for long text).
- `TableCaption`: a caption under the table.

## Forms

- `Input`: a text box; `value` + `onChange`, `placeholder`, `type` (password for a token). It checks no spelling unless `spellCheck`: a correction the Mac shows takes the first Escape, so a dialog would not close on it. Prose goes in a `Textarea`.
- `Textarea`: a multi-line box, grows with its text.
- `Checkbox`: `checked` + `onCheckedChange(checked)`; pair with a `Label`; `checked="indeterminate"` draws a dash (some of a list ticked).
- `Switch`: `checked` + `onCheckedChange(checked)`; `size` default or sm.
- `RadioGroup`: `value` + `onValueChange`; `variant` default (a column of `RadioGroupItem`s) or segmented (a segmented control of `RadioGroupChoice`s).
- `RadioGroupItem`: a round radio; `value`.
- `RadioGroupChoice`: a segment or tile in a segmented group; `value`; `variant` segment or tile; children are its text and icon.
- `Slider`: `value` + `onValueChange` (arrays: `[50]`), `min`, `max`, `step`; act on `onValueCommit`, not on every move.
- `Toggle`: a pressable button; `pressed` + `onPressedChange`; `variant` default or outline; `size` default, xs, sm or lg.
- `Select`: `value` + `onValueChange`; holds a `SelectTrigger` (with a `SelectValue`) and a `SelectContent` of `SelectItem`s.
- `SelectTrigger`: the box that opens it; `size` default or sm.
- `SelectValue`: the chosen item's text; `placeholder`.
- `SelectContent`: the open list.
- `SelectItem`: one choice; `value` (a non-empty string).
- `SelectGroup`: a group of items.
- `SelectLabel`: a group's heading.
- `SelectSeparator`: a line between groups.
- `SelectScrollUpButton`: the list's scroll arrow (SelectContent has it already).
- `SelectScrollDownButton`: likewise.

## Overlays

A plugin's page's `Dialog` lies over the whole app, as the app's own do, drawn by the page's React with its state and calls at hand. It opens only while the page is on screen in front: behind another tab or over one of the app's own dialogs it does not, and `onOpenChange(false, "owner-gone")` says so. Once open it stays when a thread or the CLI brings another tab to the front: that happens behind the dialog, and what is typed and run in it is still the page's. It goes ("owner-gone") when its tab closes, its document reloads or its plugin is turned off. A page must not hold the app: a dialog it has not drawn within 5 s goes, and so does one whose page has not answered within 2 s when the app asks it to close, which the page does by itself once `onOpenChange` has run. Keep its handler short, and anything slow after it. Nor can it keep the user there: after three Escapes that it refused within 5 s the app offers a toast whose Close it ends the dialog ("owner-gone"). A press on a toast is not one outside: its button or × leaves the dialog open. In an HTML page it lies over the page. The other overlays draw inside the page's viewer: give the page room for a long menu with a root `min-h-112` (448px; sizes go in 4px steps, `min-h-96` is 384px). An arbitrary value (`min-h-[420px]`) does nothing without `/cf/v1/tailwind.js`.

A dialog that a click opens and that answers it is made with `defineDialog` and opened with
`openDialog`: the page holds no `open` state for it, and gets its answer or why there is none.

```tsx
import { useState } from "react";
import { DialogBody, DialogButton, DialogButtons, DialogContent, DialogError, DialogHeader, DialogNotice, DialogTitle, Input, defineDialog, openDialog, useBeforeClose, type DialogResult } from "@cf/ui";

// Made once, at the module's top level: what it is given, and what it answers with.
const Rename = defineDialog<{ name: string; save: (name: string) => Promise<string | null> }, string>(({ props, resolve, cancel }) => {
  const [name, setName] = useState(props.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // While the save runs it stays, whatever the user presses: its outcome shows here.
  useBeforeClose(() => !saving);
  async function save() {
    setSaving(true);
    const failed = await props.save(name.trim());
    setSaving(false);
    if (failed) setError(failed);
    else resolve(name.trim());
  }
  return (
    <DialogContent>
      <DialogHeader><DialogTitle>Rename the board</DialogTitle></DialogHeader>
      <DialogBody><Input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} /></DialogBody>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      <DialogButtons>
        <DialogButton onClick={cancel}>Cancel</DialogButton>
        <DialogButton main disabled={!name.trim()} pending={saving} pendingLabel="Renaming…" onClick={() => void save()}>Rename</DialogButton>
      </DialogButtons>
    </DialogContent>
  );
});

// From the click on Rename: the new name, or null.
export async function renameBoard(name: string, save: (name: string) => Promise<string | null>): Promise<string | null> {
  let r: DialogResult<string>;
  try {
    r = await openDialog(Rename, { name, save });
  } catch (e) {
    // It did not open, and the user saw nothing new: busy (it is open already, and has the keyboard), refused, no-window.
    if (e instanceof DialogError) return null;
    throw e;
  }
  // Cancelled is the user's no, with how they closed it (r.reason).
  return r.status === "resolved" ? r.data : null;
}
```

A dialog over the page's own state is a `Dialog` with `open`, the page's to keep. A second question in
it is a step with Back:

```tsx
import { useState } from "react";
import { Dialog, DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogStep, DialogTitle, Input } from "@cf/ui";

export function EditRelease({ open, onOpenChange, save, remove }: { open: boolean; onOpenChange: (open: boolean) => void; save: (notes: string) => void; remove: () => void }) {
  const [notes, setNotes] = useState("");
  const [deleting, setDeleting] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogStep shown={!deleting}>
          <DialogHeader><DialogTitle>Edit v0.30.0</DialogTitle></DialogHeader>
          <DialogBody><Input aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></DialogBody>
          <DialogButtons start={<DialogButton onClick={() => setDeleting(true)}>Delete release…</DialogButton>}>
            <DialogClose asChild><DialogButton>Cancel</DialogButton></DialogClose>
            <DialogButton main onClick={() => save(notes)}>Save</DialogButton>
          </DialogButtons>
        </DialogStep>
        <DialogStep shown={deleting} onBack={() => setDeleting(false)}>
          <DialogHeader><DialogTitle>Delete v0.30.0?</DialogTitle></DialogHeader>
          <DialogBody><DialogDescription>Its tag stays. This cannot be undone.</DialogDescription></DialogBody>
          <DialogButtons>
            <DialogButton onClick={() => setDeleting(false)}>Back</DialogButton>
            <DialogButton main destructive onClick={remove}>Delete</DialogButton>
          </DialogButtons>
        </DialogStep>
      </DialogContent>
    </Dialog>
  );
}
```

- `Dialog`: `open` + `onOpenChange(open, reason)`, or a `DialogTrigger` inside it. `reason` is one of cancel (the row's Cancel), close (a ×), escape, outside (a press on the backdrop), owner-gone (the app took it away) or aborted. Every close goes one way: a step that shows with `onBack` takes Escape, then the options below, then `onBeforeClose`, then `onOpenChange(false, reason)`. Its options: `position` upper (the default, under the window's top) or center; `dismissOnOutsideClick` and `dismissOnEscape`, both on by default (with Escape off, a button must show the way out, else Escape closes all the same); `closeButton`, a × in the corner, off by default and never beside a button row; `onBeforeClose(reason)`, which may return a promise: false, or a throw, keeps it open, as while text is unsaved. It is not asked for owner-gone or aborted. ⌘W still closes the page's tab, with the question its unsaved text asks.
- `DialogTrigger`: what opens it (`asChild` around a `Button`).
- `DialogContent`: the dialog, in the app's frame with its padding and keys: ⌘Enter presses the main button, plain Enter does not, also not from a field, and its first field (or the dialog) has the keyboard when it opens, never a button. `width` sm (448, a question or a short form; the default), md (560, a form with more in it), lg (720), or the plugin's own in pixels, never wider than the window; `height` in pixels to fix it, else auto: it follows the content, and past the window's height it scrolls. No × unless the Dialog asks: Escape, a press outside and the row's Cancel close it.
- `DialogHeader`: the title and the lines under it, stacked.
- `DialogTitle`: required for accessibility; it names the thing and the action ("Remove this worktree?").
- `DialogSubtitle`: muted lines under the title, one per child (a pull request's `owner/repo #142`, then its title).
- `DialogBody`: what the dialog shows or asks for, under the header.
- `DialogDescription`: muted text, a question's text in `DialogBody`.
- `DialogNotice`: a line above the buttons in a tone's colour, no icon: `tone` warning (the default), error (what went wrong, the dialog left open; read out at once), info or success.
- `DialogButtons`: the button row; `start` is a group at its left, its first button's text on the content's edge.
- `DialogButton`: a button of the row, words alone: a text button, or with `main` the one filled button at the right; `destructive` for one that deletes. The main and destructive ones take no press in the dialog's first moment, which was meant for what was under it. `pending` while what it started runs: it takes no press, keeps its width and the keyboard, and shows `pendingLabel` ("Publishing…") if given.
- `DialogStep`: one step of a dialog that asks a second question in itself, `shown` and `onBack`: a confirmation is a step with Back in the same dialog, never a second dialog. Escape calls `onBack`. A step that is not shown keeps its fields as they were.
- `DialogClose`: closes it (`asChild` around a `DialogButton`): the row's Cancel.
- `defineDialog`: a dialog that a call opens, made once at the module's top level: `defineDialog<Props, Answer>(({ props, resolve, cancel }) => <DialogContent>…</DialogContent>)`. Its render is a component and may use hooks. The page's own providers do not reach it, so it gets what it needs in `props`. `resolve(answer)` closes it with the answer and asks no `onBeforeClose`; `cancel()` closes it as the row's Cancel does.
- `openDialog`: `const r = await openDialog(Rename, { name })` shows a `defineDialog` dialog with no `open` state in the page, and gives `{ status: "resolved", data }` or `{ status: "cancelled", reason }`, the reasons of `onOpenChange`. Its third argument takes the `Dialog`'s options and `signal`, which takes it back (`aborted`). It draws in an outlet that it adds to the page by itself.
- `DialogError`: what `openDialog` rejects with when it could not ask, by `code`: busy (that dialog is open already, and it gets the keyboard), refused (the page is not in front, or one of the app's dialogs shows), no-window (no window opened for it, or its page went first) or invalid (not made by `defineDialog`).
- `useBeforeClose`: a check of the dialog's own before it closes, in what a `Dialog` or a `defineDialog` dialog draws: `useBeforeClose(() => !starting)`. It reads the state of the render on screen, and is asked before the `Dialog`'s `onBeforeClose`, for the same reasons; false, or a throw, keeps the dialog open.
- `Popover`: `open` + `onOpenChange` or uncontrolled. It closes on a click outside it, in the page or elsewhere in the app, and when its tab is left; going to another app closes nothing. One that holds the user's own words (a comment, a note) keeps itself open: `onInteractOutside={(e) => e.preventDefault()}` on its content, so that only Escape or its own buttons close it.
- `PopoverTrigger`: what opens it (`asChild`).
- `PopoverAnchor`: positions it against another element.
- `PopoverContent`: the floating panel, 240px wide, no padding of its own: `className="p-3"` (`w-72` wider); `align`, `side`, `sideOffset`.
- `HoverCard`: a card that opens while the pointer rests on (or the keyboard focuses) its trigger, and stays while the pointer moves into it; `openDelay`, `closeDelay`; `open` + `onOpenChange` or uncontrolled.
- `HoverCardTrigger`: what opens it (`asChild`).
- `HoverCardContent`: the card, no width or padding of its own: `className="w-72 p-3"`; `align`, `side`, `sideOffset`.
- `DropdownMenu`: a menu on a button.
- `DropdownMenuTrigger`: what opens it (`asChild` around a `Button`).
- `DropdownMenuContent`: the menu; `align` start, center or end.
- `DropdownMenuItemContent`: a menu row with `title`, optional `hint`, `busy` spinner and trailing children.
- `DropdownMenuItem`: an entry; `onSelect`; `variant` destructive; `disabled`.
- `DropdownMenuCheckboxItem`: a ticked entry; `checked` + `onCheckedChange`.
- `DropdownMenuRadioGroup`: one-pick entries; `value` (the picked one's) + `onValueChange`.
- `DropdownMenuRadioItem`: one of them, a check at the picked one; `value`.
- `DropdownMenuLabel`: a heading in the menu.
- `DropdownMenuSeparator`: a line.
- `DropdownMenuShortcut`: a key hint at an entry's right.
- `DropdownMenuSub`: a submenu inside a menu.
- `DropdownMenuSubTrigger`: the entry that opens it (a chevron at its right).
- `DropdownMenuSubContent`: the submenu's entries.
- `ContextMenu`: a right-click menu around an area.
- `ContextMenuTrigger`: the area.
- `ContextMenuContent`: the menu.
- `ContextMenuItem`: an entry; `onSelect`; `variant` destructive.
- `ContextMenuCheckboxItem`: an on/off entry, a check while on; `checked` + `onCheckedChange`.
- `ContextMenuRadioGroup`: one-pick entries; `value` + `onValueChange`.
- `ContextMenuRadioItem`: one of them, a check at the picked one; `value`.
- `ContextMenuSub`: a submenu.
- `ContextMenuSubTrigger`: the entry that opens it.
- `ContextMenuSubContent`: its menu.
- `ContextMenuLabel`: a heading.
- `ContextMenuSeparator`: a line.
- `ContextMenuShortcut`: a key hint at an entry's right.
- `TooltipProvider`: around the page's root, the next tooltip opens at once while one is open. Not needed.
- `Tooltip`: `TooltipTrigger` + `TooltipContent` inside.
- `TooltipTrigger`: what it describes (`asChild`).
- `TooltipContent`: the tip, no padding of its own: `className="px-2.5 py-1.5 text-body-sm"`; `side`. Prefer `Tip`, which has it.
- `Tip`: the one-liner, `<Tip label="Archive"><Button size="icon" …/></Tip>`; `side`; only for what the trigger hides (an icon button). A disabled button gets no pointer events: put it in a `<span className="inline-flex">` inside the Tip.
- `Command`: a filterable list (cmdk): `CommandInput`, then a `CommandList` of `CommandGroup`s of `CommandItem`s.
- `CommandInput`: the search box; `placeholder`.
- `CommandList`: the scrolling list.
- `CommandEmpty`: what shows when nothing matches.
- `CommandGroup`: a group; `heading`.
- `CommandItem`: an entry; `onSelect`; `value` (what the filter matches).
- `CommandSeparator`: a line.
- `CommandShortcut`: a key hint.
- `ListBox`: a list of any length to pick one row from, in its own scroll box, with the app's cursor and keys. `label`, `items` (unique string keys), `renderItem(key)`, `onPick(key)`, `current`; `rowHeight` 30, `maxHeight` in pixels or "100%"; `tip(key)` gives `{ label, whenTruncated }`.
- `Toaster`: sonner's toasts, drawn inside the page (not the app's): render one `<Toaster />` once, then call `toast`.
- `toast`: `toast("Archived")`, `toast.success(…)`, `toast.error(e.message)`; needs a `Toaster`.

## Helpers

- `cn`: joins class names and resolves Tailwind conflicts, knowing the type roles (`cn("text-caption", active && "text-cf-text")`).

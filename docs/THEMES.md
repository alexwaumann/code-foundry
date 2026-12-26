# Themes

How a Code Foundry colour theme is written, what each colour does and how to check one. The
app resolves every colour from a small base by rules (`gui/frontend/src/themes/slots.ts`);
pages the model writes get the same colours from `/cf/v1/theme.css`. Your own themes are files
in the themes directory, read by the same rules as the curated ones: the GUI and the daemon
refuse the same files. Change them with the theme verbs (`code-foundry theme --help` lists
them: `list`, `open`, `save`, `delete`, `restore`, `set`, `ask`; `settings set appearance.theme`
and `settings reset appearance.theme_dark` for the scheme and the slots) or the Themes page's
editor, not by editing the files: each
save keeps the version it replaces (the last 10 of each theme), which a card's Undo or
`theme restore <id> --version <v>` puts back. A hand edit is read too, but adds no card.

Run from a thread, `theme save` also puts a card in that thread's conversation (the theme's
swatches and contrast, Undo, Edit, Apply when not applied) and, when it changes what a slot
shows (another theme, or new colours), a toast. Undo puts back what the slot showed
immediately before that save: another theme, or the colours the save replaced; it is offered
only while the slot still shows the card's colours. From a thread, replacing a theme the
thread did not make needs `--replace` (pass it once the user asked to change that theme), and
a theme a slot shows keeps its scheme (a light version of your dark theme needs another id).
A theme saved for the scheme the app does not show changes nothing on screen, and the save
says so; `settings set appearance.theme light` (or `dark`, `system`) switches the app. While the app is
open, `theme save` prints the app's contrast check of the file it wrote: each failing pair
with its ratio and the one it needs (`contrast: ok` when none), and the stale pins (pins whose
rule the base has moved since they were made); `theme list <id>` prints it again.
The Themes page's Ask the model opens a new thread's composer with no project, filled in to ask
for a theme (`composer.open --no-project --text …`, the palette's Ask the Model for a Theme): the
user goes on in their words and sends, and the thread makes the theme (the code-foundry skill's
`reference/making-a-theme.md`). The editor's "Also make a light pair" opens one asking for the
pair of the theme just saved.

## A theme file

```json
{
  "id": "warm-paper",
  "name": "Warm Paper",
  "scheme": "light",
  "pair": "deep-blue",
  "source": "where the colours came from",
  "base": {
    "canvas": "#e8dcc4", "surface": "#f5ecd9", "text": "#4a3b2a", "accent": "#c0622f",
    "success": "#6b8e23", "warning": "#d4a017", "error": "#c0392b", "info": "#3a7ca5",
    "highlight": "#8e5ba8", "link": "#3a7ca5",
    "terminal": {
      "foreground": "#4a3b2a", "cursor": "#4a3b2a", "cursorText": "#f5ecd9", "selection": "#d9ccb0",
      "ansi": ["#f5ecd9", "#c0392b", "#6b8e23", "#d4a017", "#3a7ca5", "#8e5ba8", "#2a9d8f", "#d9ccb0",
               "#a8977a", "#e05a47", "#88a83a", "#e8b830", "#5a9cc5", "#ae7bc8", "#4abdaf", "#4a3b2a"]
    }
  },
  "overrides": { "--cf-sidebar-row-selected": "#d2c5ae" }
}
```

- **Required**: `id`, `name`, `scheme`, `source` (optional in your own themes, which may
  also have `from` and `createdBy`), and `base` with `canvas`, `surface`, `text`,
  `accent`, `success`, `warning`, `error`, `info`, `highlight` and `terminal.foreground` and
  `terminal.ansi`. **Optional**: `pair` (the theme of the other scheme it belongs with),
  `base.link` (the info colour's text when absent), `terminal.cursor` (the foreground),
  `terminal.cursorText` (ignored under 3:1 on the cursor), `terminal.selection` (the
  foreground at 20% over the surface; replaced under 3:1 against the foreground) and
  `overrides`. Any other field is refused when a theme is saved or imported. In a file
  that is already in the themes directory it is ignored, since a later release may have
  written it, and it stays there when the app saves the theme again; the same goes for an
  override of a slot this release does not have. `createdBy` was `created_by` before 1.0,
  which is still read.
- **id**: lowercase letters and digits, words joined by single dashes, at most 64
  characters (`^[a-z0-9]+(?:-[a-z0-9]+)*$`). The daemon refuses any other id.
- **Colours** in `base` are `#rrggbb` (any case; stored lowercase).
- **ANSI order**, 16 colours: black, red, green, yellow, blue, magenta, cyan, white, then the
  bright eight in the same order. The syntax colours start from them (keywords ANSI 5 dark /
  1 light, functions 4 / 5, types 3 / 4, strings 2, numbers 6, comments 8 / 7).
- **Scheme and surface**: the surface's OKLab lightness must suit the scheme: at most 0.45
  for `dark`, at least 0.70 for `light`. Past these the text cannot reach 7:1 with room left
  for the statuses, so the rules run out of headroom (a "dark" theme on a paper surface
  resolves its statuses, link and syntax to white). A mid grey suits neither. The file is
  refused with the fix ("set "scheme": "light", or give a dark surface").

## Overrides

`overrides` sets individual slots (below) to final values: applied as is, and every slot
derived after it follows (override `--cf-surface` and the sunken, border and control mixes
move with it). The rules' contrast lifts do not apply to a pinned slot, so a text pin under
its floor (Checking a theme) stays unreadable, and the save's check lists it. Use them only
for what the rules cannot say, never to get under a floor. A key must be one of the slots below: a misspelt or
removed one (`--cf-icon`, `--cf-sidebar-row-active`) refuses the file. The Themes page's
editor calls an override a pin.

Values are `#rrggbb`, or `#rrggbbaa` for the slots that are tints and composite over what
they sit on: `--cf-accent-surface`, `--cf-selection`, `--cf-message-surface`, `--cf-scrim`,
`--cf-code-background` (dark themes; light ones use an opaque well),
and `--cf-<tone>-surface` for success, warning, error, info, highlight and update. Give
every other slot an opaque colour. `--cf-diff-addition-surface` and
`--cf-diff-deletion-surface` are the colours the diff view builds its lines from (it mixes
20% dark / 12% light of them into the pane, and draws the bars and markers in them), not
the line colour itself; `--cf-diff-addition` / `-deletion` are the +N/−N text elsewhere.
The component names, the terminal (xterm needs opaque hex) and the syntax
colours are checked opaque.

## Slots

103 in all: 72 `--cf-*` slots, 21 terminal colours (`--terminal-fg`, `-cursor`,
`-cursor-accent`, `-selection`, `-selection-inactive`, `-ansi-0` … `-ansi-15`) and 10 syntax
colours (`--syn-fg`, `-kw`, `-fn`, `-type`, `-str`, `-num`, `-com`, `--sh-cmd`, `-flag`,
`-str`). The rule for each is in `slots.ts` (`SLOTS[].rule`). A slot exists only when two
unrelated places need the distinction.

Each status tone (success, warning, error, info, highlight, update) has four:
`--cf-<tone>` is the **fill** (dots, bars, badges; at least 3:1 on the surface and canvas,
so a bright yellow stays bright), `--cf-<tone>-text` is **text** in that tone on the surface,
the canvas or its own tint (at least 4.5:1 on all four), `--cf-<tone>-surface` the **tint**
(10%), and `--cf-<tone>-foreground` text **on a solid fill**.

### Live slots

Every slot is published to pages (`/cf/v1/theme.css`, `/cf/v1/theme.json`,
`cf.onTheme`), so an override of any of them reaches a page that uses it. A page should use only
the ones promised to it ([below](#names-a-page-can-rely-on)). These are the ones the app itself
paints with, so an override shows in the app:

- Surfaces: `--cf-canvas`, `--cf-surface`, `--cf-chrome`, `--cf-surface-raised`,
  `--cf-surface-overlay`, `--cf-surface-sunken`, `--cf-border`, `--cf-border-strong`,
  `--cf-divider`, `--cf-scrim`
- Text: `--cf-text`, `--cf-text-muted`, `--cf-text-secondary`, `--cf-placeholder`,
  `--cf-icon-muted`, `--cf-link`
- Interactive: `--cf-accent`, `--cf-accent-foreground`, `--cf-accent-surface`,
  `--cf-accent-surface-foreground`, `--cf-focus`, `--cf-input`, `--cf-control`,
  `--cf-control-hover`, `--cf-control-active`, `--cf-selection`
- Status: `--cf-success`, `--cf-success-text`, `--cf-success-surface`,
  `--cf-success-foreground`, `--cf-warning`,
  `--cf-warning-text`, `--cf-warning-surface`, `--cf-warning-foreground`, `--cf-error`,
  `--cf-error-text`, `--cf-error-surface`, `--cf-error-foreground`, `--cf-info`,
  `--cf-info-text`, `--cf-info-surface`, `--cf-highlight`, `--cf-highlight-text`,
  `--cf-highlight-surface`, `--cf-update`, `--cf-update-text`, `--cf-update-surface`
- Sidebar: `--cf-sidebar`, `--cf-sidebar-foreground`, `--cf-sidebar-muted-foreground`,
  `--cf-sidebar-row-selected`, `--cf-sidebar-row-hover`
- Thread: `--cf-message-surface`, `--cf-message-foreground`, `--cf-code-background`,
  `--cf-code-foreground`, `--cf-quote-border`
- Diff: `--cf-diff-addition`, `--cf-diff-addition-surface`, `--cf-diff-deletion`,
  `--cf-diff-deletion-surface`, `--cf-diff-modified`
- Charts, in a Mermaid diagram's series (pie slices, git branches): `--cf-chart-1`,
  `--cf-chart-2`, `--cf-chart-3`, `--cf-chart-4`, `--cf-chart-5`, `--cf-chart-6`
- Terminal and syntax: all 31

Pages only (the app itself has no place for them yet):

- `--cf-info-foreground`, `--cf-highlight-foreground`, `--cf-update-foreground`,
  `--cf-sidebar-border`

## Checking a theme

`theme save` prints the running app's check of the file it wrote, and `theme list <id>`
prints it again: read it after every save and fix each failing pair before calling the
theme done (in the base first; a pin only where the base cannot). The app resolves the
slots and checks every contrast pair in `src/themes/contrastPairs.ts`: body text 7:1 on the
pane; muted, secondary and placeholder text, links, status text (on the pane, the sheet and
its own tint), text on fills and accents, code and syntax 4.5:1; fills, focus rings,
comments and chart series 3:1; the selected sidebar row 1.25:1 against the sidebar. The
curated themes pass every pair.

The floors are also the rules: `--cf-text` is lifted to 7:1 on the pane and each status
text to 4.5:1 whatever `base.text` and the tones say, so dimming `base.text` past the floor
changes nothing in the app. For less contrast ("my eyes hurt", "softer"), move `surface` and `canvas`
toward the text (a lighter dark surface, a darker light one) and soften the accent and the
terminal; the text follows to keep its floor. Pinning a text slot lower fails the check.

## Names a page can rely on

An HTML page that links `/cf/v1/theme.css`, and a plugin's page, can use these CSS variables.
They are part of the public contract: none is renamed or removed under `/cf/v1/`.

- **Surfaces**: `--cf-canvas`, `--cf-surface`, `--cf-surface-raised`, `--cf-surface-overlay`,
  `--cf-surface-sunken`, `--cf-border`, `--cf-border-strong`, `--cf-divider`
- **Text**: `--cf-text`, `--cf-text-muted`, `--cf-text-secondary`, `--cf-placeholder`,
  `--cf-icon-muted`, `--cf-link`
- **Controls**: `--cf-accent`, `--cf-accent-foreground`, `--cf-accent-surface`,
  `--cf-accent-surface-foreground`, `--cf-focus`, `--cf-input`, `--cf-control`,
  `--cf-control-hover`, `--cf-control-active`, `--cf-selection`
- **Status**: `--cf-success`, `--cf-success-text`, `--cf-success-surface`,
  `--cf-success-foreground`, `--cf-warning`, `--cf-warning-text`, `--cf-warning-surface`,
  `--cf-warning-foreground`, `--cf-error`, `--cf-error-text`, `--cf-error-surface`,
  `--cf-error-foreground`, `--cf-info`, `--cf-info-text`, `--cf-info-surface`,
  `--cf-info-foreground`, `--cf-highlight`, `--cf-highlight-text`, `--cf-highlight-surface`,
  `--cf-highlight-foreground`
- **Code and quotes**: `--cf-code-background`, `--cf-code-foreground`, `--cf-quote-border`,
  `--syn-fg`, `--syn-kw`, `--syn-fn`, `--syn-type`, `--syn-str`, `--syn-num`, `--syn-com`
- **Diff**: `--cf-diff-addition`, `--cf-diff-addition-surface`, `--cf-diff-deletion`,
  `--cf-diff-deletion-surface`, `--cf-diff-modified`
- **Charts**: `--cf-chart-1`, `--cf-chart-2`, `--cf-chart-3`, `--cf-chart-4`, `--cf-chart-5`,
  `--cf-chart-6`
- **Fonts**: `--font-sans`, `--font-mono`
- **Terminal output**: `--terminal-ansi-0`, `--terminal-ansi-1`, `--terminal-ansi-2`,
  `--terminal-ansi-3`, `--terminal-ansi-4`, `--terminal-ansi-5`, `--terminal-ansi-6`,
  `--terminal-ansi-7`, `--terminal-ansi-8`, `--terminal-ansi-9`, `--terminal-ansi-10`,
  `--terminal-ansi-11`, `--terminal-ansi-12`, `--terminal-ansi-13`, `--terminal-ansi-14`,
  `--terminal-ansi-15`: the sixteen ANSI colours, 0 to 7 and their bright 8 to 15, for coloured
  text on the canvas or the code background, not for fills or status (the Status group is for
  those)
- **Type roles**, as classes: `text-title`, `text-display`, `text-display-sm`,
  `text-heading`, `text-subheading`, `text-overline`, `text-body`, `text-body-sm`, `text-label`,
  `text-caption`, `text-caption-sm`, `text-link`, `text-code`

Everything else in the stylesheet is internal and can change in any release: the other slots
(chrome, sidebar, messages, update, scrim, the terminal's foreground, cursor and selection, and
shell colours), the component names such as `--card` and `--primary`, and the radii. They are
still served, so a page that uses one keeps working for now.

### Classes a page can rely on

`/cf/v1/ui.css` has these Tailwind utilities for a page's own layout, and none of them goes or
changes its meaning under `/cf/v1/`. Braces hold the choices, an empty one for none: `{p,px}-{1,2}`
is `p-1`, `p-2`, `px-1` and `px-2`. `<colour>` is a `--cf-` variable listed above, without its two
dashes: `bg-cf-surface`.

```classes
{,hover:}{bg,text,border}-<colour> {fill,stroke}-<colour>
text-{title,display,display-sm,heading,subheading,overline,body,body-sm,label,caption,caption-sm,link,code}
rounded-{sm,md,lg,pane,2xl,full} rounded-{t,b,l,r}-{sm,md,lg,pane,2xl}
block inline-block inline flex inline-flex grid inline-grid contents hidden table
flex-{row,col,wrap,1,auto,none} grow shrink shrink-0 grow-0
items-{start,center,end,stretch,baseline} justify-{start,center,end,between,around,evenly}
self-{start,center,end,stretch} content-{start,center,between}
{gap,gap-x,gap-y,p,px,py,pt,pb,pl,pr,m,mx,my,mt,mb,ml,mr}-{0,0.5,1,1.5,2,2.5,3,4,5,6,8,10,12,16}
{m,mx,my,mt,mb,ml,mr}-auto {space-x,space-y}-{1,2,3,4,6}
{w,h,min-w,min-h,max-w,max-h}-{0,1,2,3,4,5,6,7,8,9,10,11,12,14,16,20,24,28,32,36,40,44,48,52,56,60,64,72,80,88,96,104,112,120,128,144,160}
{w,h}-{full,auto,fit,screen,px} {min-w,min-h}-{full,fit} max-h-{full,screen}
max-w-{xs,sm,md,lg,xl,2xl,3xl,4xl,5xl,6xl,7xl,full,prose,none} size-{3,3.5,4,5,6,8,10,12}
{,sm:,md:,lg:}grid-cols-{1,2,3,4,5,6,12} {,sm:,md:,lg:}col-span-{1,2,3,4,6,full}
{sm:,md:,lg:}{flex,hidden,block,flex-row,flex-col}
overflow-{auto,hidden,visible,x-auto,y-auto} truncate whitespace-{nowrap,normal,pre-wrap}
break-{words,all} line-clamp-{1,2,3} text-{left,center,right} font-{normal,medium,semibold,bold}
tabular-nums uppercase italic {,hover:}underline no-underline
border border-{0,2,t,b,l,r,x,y,dashed,solid} divide-{x,y} divide-cf-{border,divider}
shadow shadow-{xs,sm,md,lg,xl,none} opacity-{0,50,60,70,80,100} hover:opacity-80 disabled:opacity-50
relative absolute fixed sticky static {inset,top,bottom,left,right}-{0,2,4} z-{0,10,20,50}
cursor-{pointer,default,not-allowed} select-{none,text} pointer-events-none sr-only
transition transition-{colors,opacity,transform} duration-{150,200,300} animate-{spin,pulse}
```

The sheet has more classes: what `@cf/ui`'s own components are drawn with. Those are internal, and
one that the app no longer needs can go. `artifact.attach` names each class of a page that the sheet
does not have.

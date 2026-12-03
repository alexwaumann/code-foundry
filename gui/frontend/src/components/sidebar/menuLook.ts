/**
 * The sidebar menu's controls (New thread and the search row, expanded and on the rail) answer
 * the pointer more strongly than a list row, so they read as buttons
 * (docs/notes/sidebar-new-thread-hover.md): hover fills to the selected row's strength, a press a
 * little stronger still. Each control brightens its own glyph (muted to the foreground) on hover.
 * The dark: hover repeats the light one to beat the ghost button's dark:hover.
 */
export const MENU_HOVER = "hover:bg-cf-sidebar-row-selected dark:hover:bg-cf-sidebar-row-selected";

/** A press: the selected fill with a little of the foreground mixed in, a step past the hover. */
export const MENU_PRESS = "active:bg-[color-mix(in_oklab,var(--cf-sidebar-row-selected),var(--cf-sidebar-foreground)_6%)]";

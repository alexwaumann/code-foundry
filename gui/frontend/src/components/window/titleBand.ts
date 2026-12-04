import { SHELL_GAP } from "@/design/tokens";

/**
 * Height in CSS px of a pane's header (PaneHeader, a pane's tab strip,
 * the headerless panes' DragBand, a sheet's SheetHeader). The one source: those components
 * set it as their height.
 */
export const PANE_HEADER_HEIGHT = 44;

/** Height in CSS px of the top bar's controls: its buttons and space tabs (`size-7`, `h-7`). */
export const TOP_BAR_CONTROL_HEIGHT = 28;

/**
 * Height in CSS px of the window's title band, which the top bar (components/shell/TopBar.tsx)
 * fills: its controls with the shell gap above and below, 12 + 28 + 12 = 52. The panes start
 * right under it.
 *
 * The window uses macOS's hidden-inset title bar, so web content runs under the traffic
 * lights. The band's row centres on the band, TITLE_BAND_CENTER below the top. At 100% zoom
 * that is where hidden-inset puts the lights itself (y=26); the host keeps them there as the
 * page zooms (gui/trafficlights_darwin.go).
 *
 * The band is not a native drag region: gui/main.go sets InvisibleTitleBarHeight to 0.
 * The top bar and the pane headers drag the window through the Wails runtime
 * (`--wails-draggable: drag`). See docs/notes/top-bar-alignment.md.
 */
export const TITLE_BAND_HEIGHT = SHELL_GAP + TOP_BAR_CONTROL_HEIGHT + SHELL_GAP;

/**
 * Where the band's row centres, in CSS px below the window top: the band's middle, 26.
 * gui/trafficlights_darwin.go centres the lights on it (times the zoom) from its own copy
 * of the band's height.
 */
export const TITLE_BAND_CENTER = TITLE_BAND_HEIGHT / 2;

/** Width of the traffic-light gutter at the window's left edge (the zoom button ends at x=79). */
export const TRAFFIC_LIGHT_GUTTER = 80;

/**
 * The gutter in layout px at a page zoom (percent, stores/ui.ts). The lights are native
 * and do not zoom with the page (lib/zoom.ts), so the gutter is kept at 80 screen px:
 * narrower in layout px when zoomed in, wider when zoomed out. The band's height does
 * zoom (like T3 Code's top bar), and the host keeps the lights on its zoomed centre.
 */
export function trafficLightGutter(zoom: number): number {
  return Math.round((TRAFFIC_LIGHT_GUTTER * 100) / zoom);
}

/**
 * The top bar's leading run after the traffic-light gutter, in CSS px (components/shell/TopBar.tsx
 * draws it with these): its left padding (pl-3), the app name's box, the bar's gap (gap-1) and the
 * toggle's margin (ml-2) before the sidebar toggle, and the toggle itself (size-7). The app name's
 * box is fixed at its text's width in WebKit (17px semibold "Code Foundry": 107.1px, rounded up),
 * so the toggle's right edge is a constant. Every group of the bar is 12px from the next: the
 * lights, the name, the toggle, back and forward, the space tabs.
 */
export const TOP_BAR_PAD_LEFT = 12;
export const APP_NAME_WIDTH = 108;
export const TOGGLE_GAP = 4 + 8;
export const TOGGLE_SIZE = 28;

/**
 * Where the sidebar toggle's right edge sits, in layout px from the window's left, at a page zoom
 * (percent): 80 + 12 + 108 + 12 + 28 = 240 at 100%. The sidebar's minimum and default width line
 * its right edge up with it (docs/notes/shell-model.md, "Sidebar"; docs/notes/shell-25f-sizes.md),
 * and back's left edge, 12px on, is then the first pane's.
 */
export function sidebarToggleEnd(zoom: number): number {
  return trafficLightGutter(zoom) + TOP_BAR_PAD_LEFT + APP_NAME_WIDTH + TOGGLE_GAP + TOGGLE_SIZE;
}

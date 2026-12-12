import { useState } from "react";
import { ChevronLeft, ChevronRight, PanelLeft, Plus } from "lucide-react";
import { CommandButton } from "@/components/command/CommandButton";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { APP_NAME_WIDTH, TITLE_BAND_HEIGHT, trafficLightGutter } from "@/components/window/titleBand";
import { toggleSidebar, viewActionChord } from "@/keys/bindings";
import { formatChord } from "@/keys/chord";
import { newSpace } from "@/shell/spaceActions";
import { useCanStepFocus } from "@/stores/focusHistory";
import { useLayoutStore } from "@/stores/layout";
import { useUiStore } from "@/stores/ui";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { SpaceTabs } from "./SpaceTabs";

/** The bar's one control size (titleBand.ts TOP_BAR_CONTROL_HEIGHT): a 28px box around a 16px icon, as the toggle and "+". */
const HISTORY_BUTTON = "size-7 [&_svg]:size-4";

/**
 * Back and forward through what was focused (view.back, view.forward; stores/focusHistory.ts),
 * across panes and spaces. Each dims when it would go nowhere. Reserve both
 * buttons and the gap while the first command list loads, so the tabs do
 * not shift by 58px under a pointer or a drag already in progress.
 */
function FocusHistoryButtons() {
  const back = useCanStepFocus(-1);
  const forward = useCanStepFocus(1);
  return (
    <span className="ml-2 flex min-w-14.5 shrink-0 items-center gap-0.5 [--wails-draggable:no-drag]" data-testid="top-bar-history">
      <CommandButton command="view.back" icon={ChevronLeft} className={HISTORY_BUTTON} disabled={!back} tooltipSide="bottom" data-testid="top-bar-back" />
      <CommandButton command="view.forward" icon={ChevronRight} className={HISTORY_BUTTON} disabled={!forward} tooltipSide="bottom" data-testid="top-bar-forward" />
    </span>
  );
}

/**
 * The window shell's top bar (docs/notes/shell-model.md, "Structure"): always visible, laid out on
 * its own with no alignment to the sidebar. The traffic-light gutter, the app name, the sidebar
 * toggle (the full sidebar or its icon rail), back and forward, then the space tabs (each with its
 * Needs you count), then "+" (a new space, shown at once, its name ready to type), and at the right end the
 * bell (components/notifications/NotificationBell.tsx).
 *
 * It is the window's drag band (Wails runtime, `--wails-draggable`): everything but its buttons
 * and tabs drags the window. It is the title band's height (titleBand.ts): the shell gap above and
 * below its 28px controls, the row centred on the traffic lights; the panes start right under it.
 * Its groups (lights, name, toggle, history, tabs) sit 12px apart. See docs/notes/shell-15-spaces.md
 * and docs/notes/top-bar-alignment.md.
 */
export function TopBar() {
  const gutter = useUiStore((s) => trafficLightGutter(s.zoom));
  const loaded = useLayoutStore((s) => s.loaded);
  const [renaming, setRenaming] = useState("");
  return (
    <div className="flex shrink-0 bg-cf-chrome [--wails-draggable:drag]" style={{ height: TITLE_BAND_HEIGHT }} data-testid="top-bar">
      <div className="h-full shrink-0" style={{ width: gutter }} data-testid="traffic-light-gutter" aria-hidden />
      <div className="flex h-full min-w-0 flex-1 items-center gap-1 pr-shell pl-3">
        {/* A fixed box, so the sidebar toggle's right edge is a constant the sidebar's width lines up with (titleBand.ts sidebarToggleEnd). */}
        <span className="shrink-0 text-brand whitespace-nowrap text-cf-sidebar-foreground select-none" style={{ width: APP_NAME_WIDTH }} data-testid="top-bar-app-name">
          Code Foundry
        </span>
        <span className="ml-2 flex shrink-0 items-center [--wails-draggable:no-drag]">
          <Tip label={`Toggle sidebar ${formatChord(viewActionChord(toggleSidebar))}`.trim()} side="bottom">
            <Button variant="ghost" size="icon-xs" className="size-7" aria-label="Toggle sidebar" onClick={toggleSidebar} data-testid="top-bar-sidebar-toggle">
              <PanelLeft className="size-4" />
            </Button>
          </Tip>
        </span>
        <FocusHistoryButtons />
        {loaded && (
          <>
            <SpaceTabs renaming={renaming} onRenaming={setRenaming} />
            <Tip label="New space" side="bottom">
              <Button
                variant="ghost"
                size="icon-xs"
                className="size-7 shrink-0 [--wails-draggable:no-drag]"
                aria-label="New space"
                onClick={() => {
                  void newSpace().then((id) => {
                    if (id) setRenaming(id);
                  });
                }}
                data-testid="top-bar-new-space"
              >
                <Plus className="size-4" />
              </Button>
            </Tip>
          </>
        )}
        <span className="ml-auto flex shrink-0 items-center pl-2 [--wails-draggable:no-drag]">
          <NotificationBell />
        </span>
      </div>
    </div>
  );
}
